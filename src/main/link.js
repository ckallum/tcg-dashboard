// The Whatnot link: a small HTTP server the Whatnot Comps userscript talks to.
// - Bound to 127.0.0.1, so only this Mac can reach it.
// - Every request must carry the pairing code shown in Comps (header X-Comps-Token), so other software and
//   websites can't post to it.
// - It sends no CORS headers and refuses preflights, so web pages can't read its answers; the userscript calls it
//   through Tampermonkey's GM_xmlhttpRequest, which isn't bound by CORS.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_PORT = 47616; // the userscript's default; COMPS_LINK_PORT overrides it (the smoke test uses its own)
const MAX_BODY = 256 * 1024;

class LinkError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

let server = null;
let token = null;
let tokenFile = null;
let state = { port: null, listening: false, error: null };

function newToken() {
  token = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  return token;
}

function loadToken(dir) {
  tokenFile = path.join(dir, 'link-token');
  try {
    token = fs.readFileSync(tokenFile, 'utf8').trim();
  } catch (err) {
    token = null;
  }
  if (!token) newToken();
}

function authorised(req) {
  const given = Buffer.from(String(req.headers['x-comps-token'] || ''));
  const want = Buffer.from(token);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new LinkError('Request too large', 413));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (err) {
        reject(new LinkError('Body is not JSON', 400));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/**
 * Starts the link.
 * - routes: { 'GET /v1/ping': handler, 'POST /v1/card': handler, ... }; a handler gets the parsed JSON body and
 *   returns what to send back, or throws an error whose `status` (400-599) becomes the HTTP status.
 */
function start(dir, routes, port = Number(process.env.COMPS_LINK_PORT) || DEFAULT_PORT) {
  loadToken(dir);
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'OPTIONS') return send(res, 403, { error: 'Cross-site requests are not allowed' });
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return send(res, 404, { error: 'Not found' });
    if (!authorised(req)) return send(res, 401, { error: 'Wrong or missing pairing code. Copy it from TCG Portal (Whatnot link, top right).' });
    try {
      const body = req.method === 'POST' ? await readJson(req) : {};
      const out = await route(body);
      return send(res, 200, out === undefined ? { ok: true } : out);
    } catch (err) {
      const status = err.status >= 400 && err.status < 600 ? err.status : 500;
      return send(res, status, { error: err.message || String(err) });
    }
  });
  server.on('error', (err) => {
    state = { port, listening: false, error: err.code === 'EADDRINUSE' ? `Port ${port} is in use. Is another copy of TCG Portal open?` : err.message };
  });
  server.listen(port, '127.0.0.1', () => {
    state = { port, listening: true, error: null };
  });
}

/** The link's state and pairing code, for the Link panel. */
function info() {
  return { ...state, token };
}

function stop() {
  if (server) server.close();
  server = null;
}

module.exports = { start, stop, info, newToken, LinkError };
