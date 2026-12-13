const { app, BrowserWindow, ipcMain, desktopCapturer, globalShortcut, net, dialog, shell, systemPreferences, session, nativeTheme } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const pulse = require('./pulse.js');
const connector = require('./pulse-connector.js');
const store = require('./store.js');
const link = require('./link.js');
const C = require('../core/comps.js');
const K = require('../core/connector.js');
const L = require('../core/link-data.js');

const SCAN_HOTKEY = 'Control+Alt+P'; // works while another app (the stream) has focus
const FX_FALLBACK = 0.76; // GBP per USD when the rate can't be fetched
const FX_TTL_MS = 12 * 60 * 60 * 1000;

let win = null;

// One copy at a time per data folder: copies would fight over the Whatnot link's port and Pulse's sign-in callback.
// `npm start` opens a new copy each time (open -n), so a second launch brings this window forward and quits.
const firstCopy = app.requestSingleInstanceLock();
if (!firstCopy) app.quit();
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1120,
    minHeight: 680,
    title: 'TCG Portal',
    titleBarStyle: 'hiddenInset', // the window buttons sit on the app's own top bar
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121826' : '#efebe3', // the themes' page colours, shown until it loads
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Links (eBay, Pulse) open in your normal browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------- Exchange rate ----------

let fx = { rate: null, at: 0, source: null };

/** GBP per USD for Black Label's dollar caps: ECB rate via Frankfurter, cached 12 h, with a fixed fallback. */
async function gbpPerUsd() {
  if (fx.rate && Date.now() - fx.at < FX_TTL_MS) return fx;
  try {
    const res = await net.fetch('https://api.frankfurter.app/latest?from=USD&to=GBP');
    const rate = Number((await res.json()).rates.GBP);
    if (rate > 0) fx = { rate, at: Date.now(), source: 'ECB' };
  } catch (err) {
    if (!fx.rate) fx = { rate: FX_FALLBACK, at: 0, source: 'fallback' };
  }
  return fx;
}

// ---------- Window capture ----------

function screenAccess() {
  return process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted';
}

/** Windows you can scan from, with small previews; the app's own windows are left out. */
async function captureSources() {
  const sources = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 320, height: 200 } });
  return {
    access: screenAccess(),
    sources: sources
      .filter((s) => !/^(TCG Portal|Sign in to Pulse)$/.test(s.name)) // the app's own windows
      .map((s) => ({ id: s.id, name: s.name, thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL() })),
  };
}

/** A still of one window at up to 2560 px, as base64 JPEG. */
async function captureWindow(id) {
  const sources = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 2560, height: 2560 } });
  const source = sources.find((s) => s.id === id);
  if (!source) throw new Error('That window has closed. Pick it again.');
  if (source.thumbnail.isEmpty()) throw new Error('The window came back blank. Is it minimised, or is Screen Recording allowed for this app?');
  return source.thumbnail.toJPEG(90).toString('base64');
}

// ---------- IPC ----------

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err.message || String(err), status: err.status || 0 };
    }
  });
}

// Pulse's website session is used only for its scanner; prices, search and history come from its official connector.
handle('pulse:status', () => pulse.status());
handle('pulse:signIn', () => pulse.signIn());
handle('pulse:scan', (base64) => pulse.scan(base64));
handle('connector:status', () => connector.status());
handle('connector:signIn', () => connector.signIn());
handle('connector:signOut', () => connector.signOut());
handle('pulse:search', (text) => connector.search(text));
handle('pulse:details', async (match) => {
  const d = await connector.details(match);
  recordMarket(d);
  return d;
});
handle('pulse:history', async (productId, period) => {
  const points = await connector.history(productId, period);
  quietly(() => store.recordPrices(C.withGrade(productId, null, null), K.gradeKeyOf(productId), points, 'pulse-history'));
  return points;
});
handle('fx:get', () => gbpPerUsd());
handle('capture:sources', () => captureSources());
handle('capture:window', (id) => captureWindow(id));
handle('capture:openScreenSettings', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'));
// macOS checks camera access against the app that launched this one; `npm start` opens Electron as its own app
// so the prompt names Electron. Launched from a terminal or another app, the answer is that app's permission.
handle('camera:ask', async () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('camera') : true));
handle('camera:openSettings', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Camera'));
// Sold prices you type in for a raw card (from Ungraded, say); each call answers with all of the card's, oldest first.
handle('own:list', (cardId) => store.ownPrices(String(cardId)));
// Card pictures. Pulse's connector has none, so a card found by search gets the picture its public Pulse page names
// for link previews (robots.txt allows fetching it): one plain request per card, without the website login, kept for
// the rest of the run here and with the lookup in the window.
const pictures = new Map();
const PICTURE_AGENT = 'TCGPortal/0.1 (+https://ckallum.com/tcg-dashboard/)';
handle('pulse:image', async (slug) => {
  if (typeof slug !== 'string' || !/^[a-z0-9-]{1,200}$/i.test(slug)) throw new Error('Not a Pulse card page');
  if (pictures.has(slug)) return pictures.get(slug);
  const res = await fetch(`https://pulsetcg.io/cards/${slug}`, { headers: { 'User-Agent': PICTURE_AGENT }, signal: AbortSignal.timeout(10000) });
  const url = res.ok ? K.ogImageOf(await res.text()) : null;
  pictures.set(slug, url);
  return url;
});
// Similar cards' raw and PSA prices, for estimating a raw price the card lacks from its slab prices.
handle('pulse:pairs', (match, rarity, grade, condition, value) => {
  if (!match || typeof match.product_id !== 'string') throw new Error('A card match is needed');
  if (![5, 6, 7, 8, 9, 10].includes(grade) || !['nm', 'lp'].includes(condition) || !(value > 0)) throw new Error('Not a slab to estimate from');
  return connector.slabPairs(match, typeof rarity === 'string' ? rarity : null, grade, condition, value);
});
handle('own:set', (cardId, grade, gbp) => {
  if (!C.GRADES.includes(grade)) throw new Error('A sold price is for a condition or a slab grade');
  if (!(typeof gbp === 'number' && gbp > 0 && gbp < 1e7)) throw new Error('Type a price in pounds');
  store.setOwnPrice(String(cardId), grade, Math.round(gbp * 100) / 100, new Date().toISOString().slice(0, 10));
  return store.ownPrices(String(cardId));
});
handle('own:clear', (cardId, grade) => {
  if (!C.GRADES.includes(grade)) throw new Error('A sold price is for a condition or a slab grade');
  store.clearOwnPrice(String(cardId), grade, C.ownSince());
  return store.ownPrices(String(cardId));
});
handle('history:list', () => store.list());
handle('history:get', (id) => store.get(id));
handle('history:upsert', (entry) => store.upsert(entry));
handle('history:remove', (id) => store.remove(id));
handle('history:export', async () => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Export price list',
    defaultPath: path.join(app.getPath('documents'), `comps-${new Date().toISOString().slice(0, 10)}.csv`),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, store.toCsv());
  return filePath;
});
handle('purchases:list', () => store.listPurchases());
handle('purchases:add', (p) => store.addPurchase(p));
handle('purchases:remove', (id) => store.removePurchase(id));
handle('purchases:refresh', () => refreshPurchaseValues());
handle('purchases:export', async () => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Export purchases',
    defaultPath: path.join(app.getPath('documents'), `comps-bought-${new Date().toISOString().slice(0, 10)}.csv`),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, store.purchasesCsv());
  return filePath;
});
handle('link:info', () => link.info());
handle('link:newToken', () => {
  link.newToken();
  return link.info();
});

/** Fetches today's Pulse price for every purchased card and slab (10 products a call), then lists purchases. */
async function refreshPurchaseValues() {
  const ids = L.valueIds(store.listPurchases());
  const day = new Date().toISOString().slice(0, 10);
  for (let i = 0; i < ids.length; i += 10) {
    const products = await connector.products(ids.slice(i, i + 10));
    quietly(() => {
      for (const p of L.pricesFromProducts(products)) store.recordPrices(p.cardId, p.grade, [{ date: day, value: p.value }], 'pulse-market');
    });
  }
  return store.listPurchases();
}

// ---------- The Whatnot link ----------

/** Turns "Pulse isn't connected" into a status the userscript won't mistake for a wrong pairing code. */
async function viaConnector(task) {
  try {
    return await task();
  } catch (err) {
    if (err.status === 401) throw new link.LinkError('Connect Pulse in TCG Portal first (Connect Pulse, top right).', 503);
    throw err;
  }
}

const tell = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

const LINK_ROUTES = {
  'GET /v1/ping': async () => ({ ok: true, app: 'TCG Portal', version: app.getVersion(), connected: (await connector.status()).connected }),

  /** { text } -> [{ match, slug }] */
  'POST /v1/search': ({ text }) => {
    if (!text || typeof text !== 'string') throw new link.LinkError('Search needs text', 400);
    return viaConnector(() => connector.search(text.slice(0, 120)));
  },

  /**
   * A card the script recognised: { match, grade, listing: { title, url } }.
   * - Prices it, adds or updates its row in the price list (one per card per show), and returns what the script shows.
   */
  'POST /v1/card': async ({ match, grade, listing }) => {
    if (!match || typeof match.product_id !== 'string' || !match.product_id.startsWith('card:')) throw new link.LinkError('A card match is needed', 400);
    const details = await viaConnector(() => connector.details(match));
    recordMarket(details);
    const own = C.currentOwnPrices(store.ownPrices(C.withGrade(match.product_id, null, null)));
    const row = store.upsert(L.lookupEntry(details, { grade, listing, own }));
    tell('link:lookup', row);
    return { lookupId: row.id, ...L.scriptView(details) };
  },

  /** { productIds } (up to 10) -> { [productId]: NM price or null }, for the script's other matches. */
  'POST /v1/nm': async ({ productIds }) => {
    const ids = (Array.isArray(productIds) ? productIds : []).filter((id) => typeof id === 'string').slice(0, 10);
    const raws = ids.map((id) => C.withGrade(id, null, null));
    const products = await viaConnector(() => connector.products([...new Set(raws)]));
    const nm = Object.fromEntries(products.map((p) => [p.productId, C.toPrice(p.pricesByCondition ? p.pricesByCondition.nm : p.marketPrice)]));
    return Object.fromEntries(ids.map((id, i) => [id, nm[raws[i]] ?? null]));
  },

  /**
   * Pulse's weekly price for a card at one grade, for the script's chart: { productId, grade, period } -> [{ date, value }].
   * - productId: any of the card's Pulse ids. grade: a raw condition (charted as the raw card, which Pulse prices as NM)
   *   or a slab grade. period: '90d', or '1y' (the default). Values are GBP; weeks without sales come as 0.
   * - The points go into the price record, as the app's own Trends tab does.
   */
  'POST /v1/history': async ({ productId, grade, period }) => {
    if (typeof productId !== 'string' || !productId.startsWith('card:')) throw new link.LinkError('A card id is needed', 400);
    if (!C.GRADES.includes(grade)) throw new link.LinkError('Not a grade TCG Portal prices', 400);
    const slab = C.SLABS[grade];
    const id = slab ? C.withGrade(productId, slab[0], slab[1]) : C.withGrade(productId, null, null);
    const points = await viaConnector(() => connector.history(id, period === '90d' ? '90d' : '1y'));
    quietly(() => store.recordPrices(C.withGrade(productId, null, null), K.gradeKeyOf(id), points, 'pulse-history'));
    return points;
  },

  /** A purchase from the script: see store.addPurchase; source is always 'whatnot'. */
  'POST /v1/purchase': (p) => {
    const purchase = store.addPurchase({ ...p, source: 'whatnot' });
    tell('link:purchase', purchase);
    return purchase;
  },

  /** { lookupId } -> brings Comps to the front with that lookup open. */
  'POST /v1/open': ({ lookupId }) => {
    if (!store.get(lookupId)) throw new link.LinkError('TCG Portal has no such lookup', 404);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    tell('link:open', lookupId);
    return { ok: true };
  },
};

/** Runs a price-record write without letting a database problem fail the lookup that triggered it. */
function quietly(fn) {
  try {
    fn();
  } catch (err) {
    console.error('Could not record prices:', err.message);
  }
}

/** Records today's Pulse price for each condition and grade of a card, building Comps' own price record. */
function recordMarket(d) {
  const day = (d.fetchedAt || new Date().toISOString()).slice(0, 10);
  const cardId = C.withGrade(d.match.product_id, null, null);
  quietly(() => {
    for (const [grade, p] of Object.entries(d.prices || {})) {
      if (p && p.value > 0) store.recordPrices(cardId, grade, [{ date: day, value: p.value }], 'pulse-market');
    }
  });
}

// ---------- Lifecycle ----------

app.whenReady().then(() => {
  if (!firstCopy) return;
  store.open(app.getPath('userData'));
  link.start(app.getPath('userData'), LINK_ROUTES);
  // The renderer only asks for the camera.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'media'));
  createWindow();
  globalShortcut.register(SCAN_HOTKEY, () => {
    if (!win) return;
    win.showInactive();
    win.webContents.send('hotkey:scan');
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => pulse.setQuitting());
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  link.stop();
  store.close();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
