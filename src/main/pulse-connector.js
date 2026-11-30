// Pulse's official connector ("Pulse for AI"): prices, changes, sales counts, population and price history.
// - Comps is a public OAuth client, identified by the document at CLIENT_ID (published from the tcg-dashboard repo).
// - Sign-in uses PKCE in your normal browser, which returns to a one-off server on 127.0.0.1:REDIRECT_PORT.
// - Tokens live in userData, encrypted with the OS keychain via safeStorage; access tokens refresh when they expire.
// - Data calls are MCP tool calls (JSON-RPC over HTTP) to the connector.
const { app, shell, safeStorage } = require('electron');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../core/comps.js');
const G = require('../core/grading.js');
const K = require('../core/connector.js');

const CLIENT_ID = 'https://ckallum.com/tcg-dashboard/oauth-client.json';
const AUTHORIZE = 'https://pulsetcg.io/oauth/authorize';
const TOKEN = 'https://pulsetcg.io/oauth/token';
const MCP = 'https://mcp.pulsetcg.io/mcp';
const REDIRECT_PORT = 47615; // must match redirect_uris in the client document
const REDIRECT = `http://127.0.0.1:${REDIRECT_PORT}/callback`;
const SCOPE = 'market:read offline_access';
const SIGN_IN_TIMEOUT = 5 * 60 * 1000;
const MAX_SEARCH_RESULTS = 8;

class ConnectorError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// ---------- Tokens ----------

const tokenFile = () => path.join(app.getPath('userData'), 'pulse-connector.bin');

async function loadTokens() {
  try {
    const raw = fs.readFileSync(tokenFile());
    const text = (await safeStorage.isAsyncEncryptionAvailable()) ? (await safeStorage.decryptStringAsync(raw)).result : raw.toString('utf8');
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

async function saveTokens(tokens) {
  const text = JSON.stringify(tokens);
  const data = (await safeStorage.isAsyncEncryptionAvailable()) ? await safeStorage.encryptStringAsync(text) : text;
  fs.writeFileSync(tokenFile(), data, { mode: 0o600 });
}

function clearTokens() {
  fs.rmSync(tokenFile(), { force: true });
  session = null;
}

/** Saves a token response, keeping the old refresh token when the server doesn't send a new one. */
async function storeTokenResponse(body, previous) {
  const tokens = {
    access: body.access_token,
    refresh: body.refresh_token || (previous && previous.refresh) || null,
    expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
  };
  await saveTokens(tokens);
  return tokens;
}

async function tokenRequest(form) {
  const res = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(CALL_TIMEOUT),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ConnectorError(body.error_description || body.error || `Pulse sign-in failed (${res.status})`, res.status === 400 ? 401 : res.status);
  return body;
}

async function refresh(tokens) {
  if (!tokens || !tokens.refresh) throw new ConnectorError('Connect Pulse first (top right).', 401);
  try {
    return await storeTokenResponse(await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh, client_id: CLIENT_ID, resource: MCP }), tokens);
  } catch (err) {
    if (err.status === 401) clearTokens();
    throw err;
  }
}

/** A usable access token, refreshed when it's within a minute of expiring. */
async function accessToken() {
  const tokens = await loadTokens();
  if (!tokens) throw new ConnectorError('Connect Pulse first (top right).', 401);
  if (tokens.expiresAt - Date.now() > 60 * 1000) return tokens.access;
  return (await refresh(tokens)).access;
}

// ---------- Sign-in ----------

const base64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:16px -apple-system,sans-serif;max-width:32em;margin:15vh auto;color:#1f2a44"><h1 style="font-size:22px">${title}</h1><p>${text}</p></body>`;

let signingIn = null;

/**
 * Signs in to Pulse in your browser and keeps the tokens.
 * - Resolves true once connected; rejects if you decline, the browser never returns, or Pulse refuses the app.
 * - A second call while one is waiting returns the same sign-in.
 */
function signIn() {
  if (signingIn) return signingIn;
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  const state = base64url(crypto.randomBytes(16));
  signingIn = new Promise((resolve, reject) => {
    let timer = null;
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, REDIRECT);
      if (url.pathname !== '/callback') {
        res.writeHead(404).end();
        return;
      }
      const finish = (ok, title, text) => {
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(title, text));
        clearTimeout(timer);
        server.close();
      };
      if (url.searchParams.get('state') !== state) {
        finish(false, 'Sign-in not recognised', 'This sign-in did not come from TCG Portal. Start again from the app.');
        reject(new ConnectorError('Pulse sign-in did not match. Try again.', 0));
        return;
      }
      const error = url.searchParams.get('error');
      if (error) {
        finish(false, 'Not connected', 'TCG Portal was not connected to Pulse. You can close this tab.');
        reject(new ConnectorError(url.searchParams.get('error_description') || `Pulse sign-in: ${error}`, 0));
        return;
      }
      try {
        const body = await tokenRequest({
          grant_type: 'authorization_code',
          code: url.searchParams.get('code'),
          redirect_uri: REDIRECT,
          client_id: CLIENT_ID,
          code_verifier: verifier,
          resource: MCP,
        });
        await storeTokenResponse(body, null);
        session = null;
        finish(true, 'TCG Portal is connected to Pulse', 'You can close this tab and go back to TCG Portal.');
        resolve(true);
      } catch (err) {
        finish(false, 'Not connected', `Pulse refused the sign-in: ${err.message}`);
        reject(err);
      }
    });
    server.on('error', (err) => reject(new ConnectorError(`Couldn't start the sign-in listener on port ${REDIRECT_PORT}: ${err.message}`, 0)));
    server.listen(REDIRECT_PORT, '127.0.0.1', () => {
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT,
        scope: SCOPE,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        resource: MCP,
      });
      shell.openExternal(`${AUTHORIZE}?${params}`);
      timer = setTimeout(() => {
        server.close();
        reject(new ConnectorError('Pulse sign-in timed out. Try again.', 0));
      }, SIGN_IN_TIMEOUT);
    });
  }).finally(() => {
    signingIn = null;
  });
  return signingIn;
}

async function status() {
  return { connected: Boolean(await loadTokens()) };
}

function signOut() {
  clearTokens();
  return true;
}

// ---------- MCP calls ----------

let session = null; // { id } once initialised; cleared on sign-in and sign-out
let nextId = 1;

/**
 * The JSON-RPC message answering `id` from a JSON or event-stream response.
 * - An event stream can stay open after the answer, so events are read as they arrive and reading stops at ours.
 */
async function readRpc(res, id) {
  const type = res.headers.get('content-type') || '';
  if (!type.includes('text/event-stream')) {
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return null;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, '');
        const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
        if (!data) continue;
        const msg = JSON.parse(data);
        if (msg.id === id) return msg;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

const CALL_TIMEOUT = 30 * 1000;

async function post(message, token) {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (session && session.id) headers['Mcp-Session-Id'] = session.id;
  return fetch(MCP, { method: 'POST', headers, body: JSON.stringify(message), signal: AbortSignal.timeout(CALL_TIMEOUT) });
}

async function initialise(token) {
  const id = nextId++;
  const res = await post({
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'TCG Portal', version: app.getVersion() } },
  }, token);
  if (res.status === 401) throw new ConnectorError('unauthorised', 401);
  if (!res.ok) throw new ConnectorError(`Pulse connector unavailable (${res.status})`, res.status);
  const msg = await readRpc(res, id);
  if (msg && msg.error) throw new ConnectorError(msg.error.message, 0);
  session = { id: res.headers.get('mcp-session-id') };
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, token);
}

/**
 * Calls one connector tool and returns its result data.
 * - Refreshes the token once on a 401, and starts a new session once if the old one has expired.
 */
async function callTool(name, args, retried = false) {
  let token = await accessToken();
  try {
    if (!session) await initialise(token);
    const id = nextId++;
    const res = await post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, token);
    if (res.status === 401) throw new ConnectorError('unauthorised', 401);
    if (res.status === 404 && session && session.id) throw new ConnectorError('session expired', 404);
    if (!res.ok) throw new ConnectorError(`Pulse connector error (${res.status})`, res.status);
    const msg = await readRpc(res, id);
    if (!msg) throw new ConnectorError('Pulse connector sent no answer', 0);
    if (msg.error) throw new ConnectorError(msg.error.message, 0);
    const result = msg.result || {};
    const text = (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    if (result.isError) throw new ConnectorError(text || `${name} failed`, 0);
    return result.structuredContent || (text ? JSON.parse(text) : null);
  } catch (err) {
    if (retried || ![401, 404].includes(err.status)) {
      if (err.status === 401) throw new ConnectorError('Pulse sign-in expired. Connect Pulse again (top right).', 401);
      throw err;
    }
    session = null;
    if (err.status === 401) token = (await refresh(await loadTokens())).access;
    return callTool(name, args, true);
  }
}

// ---------- What the app asks for ----------

/** Cards matching typed text such as "Dragonite 149 JP": [{ match, slug }], raw cards only. */
async function search(text) {
  const body = await callTool('search_products', { query: text, game: 'pokemon', limit: 20 });
  return ((body && body.products) || [])
    .filter((p) => String(p.productId || '').startsWith('card:') && !p.grading)
    .slice(0, MAX_SEARCH_RESULTS)
    .map(K.productToMatch);
}

/** Prices, market figures and population for a card and its slab grades (see connector.detailsFrom). */
async function details(match) {
  const { raw, slabs } = K.detailIds(match);
  const ids = [raw, ...Object.values(slabs)];
  const found = [];
  for (let i = 0; i < ids.length; i += 10) found.push(...(await products(ids.slice(i, i + 10)))); // 10 ids per call
  return { ...K.detailsFrom(match, found), fetchedAt: new Date().toISOString() };
}

/** get_product_details for up to 10 product ids: the connector's products, in any order; unknown ids are left out. */
async function products(ids) {
  const body = await callTool('get_product_details', { productIds: ids.slice(0, 10) });
  return (body && body.products) || [];
}

const PAIR_CARDS = 10; // similar cards priced raw for one estimate: get_product_details takes 10 ids
const PAIRS_KEPT = 6 * 3600 * 1000; // how long similar cards' prices are reused, in ms
const pairsCache = new Map();

/**
 * Raw and PSA prices of cards like this one, for estimating its raw price from a slab's (Grading.estimateRaw).
 * - grade: PSA grade 5 to 10; condition: whose raw price to pair, 'nm' or 'lp'; value: this card's slab price in GBP.
 * - Similar means the same rarity, with a PSA price between a third and three times value. They come from the
 *   card's set, or from its era in the same language when the set has fewer than Grading.SHARE_MIN of them.
 * - Returns { scope: 'set' | 'era', era, rarity, min, max, pairs: [{ raw, slab, name, number }] }; min and max
 *   bound the slab prices looked at, so a value outside them needs a fresh look.
 */
async function slabPairs(match, rarity, grade, condition, value) {
  const set = K.setIdOf(match.product_id);
  const era = K.eraOf(set);
  const min = Math.round((value / 3) * 100) / 100;
  const max = Math.round(value * 300) / 100;
  const key = [set, rarity, grade, condition, min, max].join('|');
  const hit = pairsCache.get(key);
  if (hit && Date.now() - hit.at < PAIRS_KEPT) return hit.result;

  const screen = { productType: 'cards', gradingCompany: 'PSA', grade: String(grade), price: { min, max }, limit: 50, sortBy: 'price' };
  if (rarity) screen.rarities = [rarity];
  let result = { scope: 'set', era, rarity, min, max, pairs: await screenPairs({ ...screen, setIds: [set] }, match, condition, value) };
  if (result.pairs.length < G.SHARE_MIN && era) {
    const pairs = await screenPairs({ ...screen, seriesPrefixes: [era], languages: [K.languageOf(match.product_id)] }, match, condition, value);
    if (pairs.length > result.pairs.length) result = { ...result, scope: 'era', pairs };
  }
  pairsCache.set(key, { at: Date.now(), result });
  return result;
}

/** Runs one market screen of slabs and prices the nearest PAIR_CARDS of them raw. */
async function screenPairs(screen, match, condition, value) {
  const body = await callTool('run_market_screen', screen);
  const rows = K.nearestSlabs((body && body.rows) || [], value, C.withGrade(match.product_id, null, null), PAIR_CARDS);
  if (!rows.length) return [];
  return K.slabPairsOf(rows, await products(rows.map((r) => C.withGrade(r.productId, null, null))), condition);
}

/** Pulse's price history for one product: [{ date, value }] in GBP over `period` ('7d', '30d', '90d' or '1y'). */
async function history(productId, period = '1y') {
  const body = await callTool('get_price_history', { productId, period });
  return (body && body.points) || [];
}

module.exports = { CLIENT_ID, status, signIn, signOut, search, details, products, history, slabPairs, ConnectorError };
