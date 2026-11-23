// Pulse access through your own login.
// - A hidden window stays on pulsetcg.io in its own persistent session; "Sign in" shows it so you can log in once.
// - Requests run inside that page with fetch, exactly as Pulse's site makes them (cookies, CSRF token), since
//   Pulse's API is private to its own pages.
const { BrowserWindow } = require('electron');
const C = require('../core/comps.js');

const PULSE = 'https://pulsetcg.io';
const PARTITION = 'persist:pulse';
const MAX_MATCHES = 5; // the scanner returns every card in view, background ones included
const MAX_SEARCH_RESULTS = 8;

class PulseError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

let win = null;
let quitting = false;

function setQuitting() {
  quitting = true;
}

/** The Pulse window, created hidden on first use and kept alive (closing it only hides it). */
async function pulseWindow() {
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({
      show: false,
      width: 1100,
      height: 820,
      title: 'Sign in to Pulse',
      webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true },
    });
    win.on('close', (e) => {
      if (!quitting) {
        e.preventDefault();
        win.hide();
      }
    });
    await win.loadURL(`${PULSE}/`);
  } else if (!win.webContents.getURL().startsWith(PULSE)) {
    // Sign-in can pass through Google or Apple pages; requests must run on Pulse's own origin.
    await win.loadURL(`${PULSE}/`);
  }
  return win;
}

// ---------- Code that runs inside the Pulse page ----------
// These are serialised with toString(), so they must not use anything from this file.

/** Runs [{ method, path, json }] in parallel; returns [{ status, body }] in the same order. */
async function pageBatch(requests) {
  let csrf = null;
  const token = async () => {
    if (!csrf) csrf = (await (await fetch('/api/csrf-token', { credentials: 'include' })).json()).csrfToken;
    return csrf;
  };
  const one = async (req) => {
    try {
      const init = { method: req.method, credentials: 'include', headers: {} };
      if (req.method !== 'GET') {
        init.headers['X-CSRF-Token'] = await token();
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(req.json);
      }
      const r = await fetch(req.path, init);
      let body = null;
      try {
        body = await r.json();
      } catch (e) {
        body = null;
      }
      return { status: r.status, body };
    } catch (e) {
      return { status: 0, body: { message: String(e) } };
    }
  };
  return Promise.all(requests.map(one));
}

/** Sends a JPEG (base64) to Pulse's card scanner; returns { status, body }. */
async function pageScan(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const form = new FormData();
  form.append('files', new Blob([bytes], { type: 'image/jpeg' }), 'frame.jpg');
  const csrf = (await (await fetch('/api/csrf-token', { credentials: 'include' })).json()).csrfToken;
  const r = await fetch('/api/scan?mode=single', { method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': csrf }, body: form });
  let body = null;
  try {
    body = await r.json();
  } catch (e) {
    body = null;
  }
  return { status: r.status, body };
}

// ---------- Main-process API ----------

async function inPage(fn, ...args) {
  const w = await pulseWindow();
  return w.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`, true);
}

function check(res, what) {
  if (res.status >= 200 && res.status < 300) return res.body;
  if (res.status === 401) throw new PulseError('Sign in to Pulse first (top right).', 401);
  const detail = (res.body && (res.body.error || res.body.message)) || `HTTP ${res.status}`;
  throw new PulseError(`${what} failed: ${detail}`, res.status);
}

/** Whether the Pulse session is signed in. Signed out, /api/auth/user still answers 200, with { user: null }. */
async function status() {
  const [res] = await inPage(pageBatch, [{ method: 'GET', path: '/api/auth/user' }]);
  return { signedIn: res.status === 200 && Boolean(res.body && res.body.user) };
}

/**
 * Shows the Pulse window for signing in; resolves once signed in, or false if the window is closed first.
 * - Polls every 2 s while the window is open.
 */
async function signIn() {
  const w = await pulseWindow();
  w.show();
  w.focus();
  return new Promise((resolve) => {
    const timer = setInterval(async () => {
      if (w.isDestroyed() || !w.isVisible()) {
        clearInterval(timer);
        resolve((await status().catch(() => ({ signedIn: false }))).signedIn);
        return;
      }
      if (!w.webContents.getURL().startsWith(PULSE)) return;
      const s = await status().catch(() => ({ signedIn: false }));
      if (s.signedIn) {
        clearInterval(timer);
        w.hide();
        resolve(true);
      }
    }, 2000);
  });
}

/** Scans a JPEG (base64); resolves to up to MAX_MATCHES matches, best first. */
async function scan(base64) {
  const body = check(await inPage(pageScan, base64), 'Scan');
  const result = body && body.results && body.results[0];
  if (!result || !result.success) throw new PulseError((result && (result.error || result.errorMessage)) || 'Scan failed', 0);
  return (result.matches || []).slice(0, MAX_MATCHES).map((m) => ({
    product_id: m.product_id,
    card_name: m.card_name,
    set_name: m.set_name,
    card_number: m.card_number,
    language: m.language,
    image_url: m.image_url || null,
  }));
}

/** Pulse's own search for typed text such as "Dragonite 149 JP"; resolves to [{ match, slug }]. */
async function search(text) {
  const [res] = await inPage(pageBatch, [{ method: 'GET', path: `/api/v2/search/all?q=${encodeURIComponent(text)}&limit=10` }]);
  const body = check(res, 'Search');
  return ((body && body.items) || [])
    .filter((item) => String(item.productId || '').startsWith('card:'))
    .slice(0, MAX_SEARCH_RESULTS)
    .map((item) => ({ match: C.searchItemToMatch(item), slug: item.slug || null }));
}

/**
 * Everything the app shows for one card, in one round trip to the Pulse page.
 * - prices: { nm, lp, mp, hp, psa10, psa9, psa8, ace10 } market prices in GBP.
 * - pop: PSA population, or null.
 * - sales: every UK and US eBay sale Pulse has for the raw card and each slab grade, newest first, in GBP.
 * - slug: the card's Pulse page, when found.
 */
async function details(match, knownSlug) {
  const raw = C.withGrade(match.product_id, null, null);
  const slabIds = Object.fromEntries(Object.entries(C.SLABS).map(([key, [grader, grade]]) => [key, C.withGrade(match.product_id, grader, grade)]));
  const enc = encodeURIComponent;
  const requests = [
    { method: 'POST', path: '/api/internal/market-data', json: { productIds: [raw, ...Object.values(slabIds)], metrics: ['market_price', 'last_sold_price'] } },
    { method: 'POST', path: '/api/grade-population', json: { productIds: [raw] } },
  ];
  const saleLookups = [];
  for (const [region, site] of [['uk', 'sold'], ['us', 'sold-us']]) {
    // The /recent lists are fresh but per product; the plain list adds older raw sales.
    saleLookups.push({ region, path: `/api/ebay-listings/${site}/${enc(raw)}` });
    for (const id of [raw, ...Object.values(slabIds)]) saleLookups.push({ region, path: `/api/ebay-listings/${site}/${enc(id)}/recent` });
  }
  for (const s of saleLookups) requests.push({ method: 'GET', path: s.path });
  if (!knownSlug) requests.push({ method: 'GET', path: `/api/v2/search/all?q=${enc(C.searchQueryFor(match))}&limit=10` });

  const results = await inPage(pageBatch, requests);
  const market = check(results[0], 'Prices') || {};
  const popBody = results[1].status === 200 ? results[1].body || {} : {};

  const prices = { ...C.parseConditionPrices(market[raw]) };
  for (const [key, id] of Object.entries(slabIds)) prices[key] = C.parseGradedPrice(market[id]);

  const saleLists = saleLookups.map((s, i) => {
    const res = results[2 + i];
    return res.status === 200 ? C.normalizeSales(res.body, s.region) : [];
  });

  let slug = knownSlug || null;
  if (!knownSlug) {
    const res = results[results.length - 1];
    const hit = ((res.body && res.body.items) || []).find((item) => item.productId === match.product_id || item.productId === raw);
    slug = hit ? hit.slug : null;
  }

  return { match, prices, pop: C.parsePsaPop(popBody[raw]), sales: C.mergeSales(saleLists), slug, fetchedAt: new Date().toISOString() };
}

module.exports = { PULSE, status, signIn, scan, search, details, setQuitting, PulseError };
