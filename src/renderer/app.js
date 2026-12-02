'use strict';

// `api` is the preload bridge (window.api); it can't be redeclared here.
const C = window.Comps;
const G = window.Grading;
const T = window.Trends;
const $ = (id) => document.getElementById(id);

// ---------- Small helpers ----------

/** Builds an element. Children are strings, nodes or arrays of them at any depth; null/false children are skipped. Text is never parsed as HTML. */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

/** Replaces an element's children, skipping null/false (replaceChildren would print them as text). */
function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
}

// Remembered UI choices only (tab, camera, window); lookups live in the history file.
const prefs = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : JSON.parse(v);
    } catch (err) {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* preferences are a convenience */
    }
  },
};

/** Unwraps an IPC result, throwing its error (with the HTTP status) on failure. */
async function call(fn, ...args) {
  const res = await fn(...args);
  if (!res.ok) {
    const err = new Error(res.error);
    err.status = res.status;
    throw err;
  }
  return res.value;
}

/** Pounds without pence when they're whole ("£125", "£182.40"), with a true minus sign. */
const money = (n) => C.gbp(n).replace(/\.00$/, '').replace('-', '\u2212');
const signedMoney = (n) => C.signedGbp(n).replace(/\.00$/, '').replace('-', '\u2212');
const fmtLabel = (v) => (v === null || v === undefined ? '-' : `£${Number.isInteger(v) ? v.toLocaleString('en-GB') : v.toFixed(2)}`);
const pct = (x) => `${Math.round(x * 100)}%`;

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  const opts = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (d.getUTCFullYear() !== new Date().getUTCFullYear()) opts.year = '2-digit';
  return d.toLocaleDateString('en-GB', opts);
}

function fmtWhen(iso) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`;
}

/** The status line under the finder; `action` ({ label, onclick }) adds a button, such as one to sign in. */
function setStatus(text, kind, action) {
  const el = $('status');
  el.className = `status${kind === 'error' ? ' error' : ''}`;
  fill(el,
    kind === 'busy' ? h('span', { class: 'busy-dot' }) : null,
    h('span', null, text || ''),
    action ? h('button', { class: 'btn ghost small', type: 'button', onclick: action.onclick }, action.label) : null);
}

// ---------- State ----------

const state = {
  source: prefs.get('source', 'camera'),
  signedIn: false,
  busy: false,
  fx: { rate: 0.76, source: 'fallback' },
  matches: [],
  slugs: {},
  selected: 0,
  details: {}, // product id -> details from the main process
  condition: 'nm',
  gradeInputs: null, // your edits to the grading inputs; null means use the computed values
  lookup: null, // { id, at, how } of the history entry being shown
  savedAt: null, // when showing a history entry, when its prices were fetched
  showAllSales: false,
  showAllMatches: false, // "Not this card?" lists every match, not just the first few
  history: [],
  purchases: [], // what you bought, newest first, each with its latest Pulse value
  list: prefs.get('leftList', 'lookups'), // the left pane's list: 'lookups' (price list) or 'bought'
  page: prefs.get('page', 'buy'), // 'buy' (price it, check an asking price) or 'grade' (whether, and where, to grade)
  tabs: { buy: prefs.get('buyTab', 'market'), grade: prefs.get('gradeTab', 'grading') }, // each page's inspector tab
  buy: { ask: null, extra: null }, // the asking price and the postage and fees on top, for the card on screen
  margin: prefs.get('buyMargin', 0.2), // the share of a card's value you want to keep when you buy it to sell on
  company: prefs.get('ladderCompany', 'psa'), // the grading company the ladder shows: 'psa' or 'ace'
  aceSelect: prefs.get('aceSelect', false), // you're an AceSelect member, so ACE's Core and Value tiers are yours
  trendPeriod: prefs.get('trendPeriod', '1y'), // the Trends chart's span: '3m' or '1y'
  trendSeries: null, // the grade the Trends chart shows; null follows the condition you're on
  trendsStale: true, // the Trends tab needs drawing next time it's shown (it measures its own width)
  shownPrice: null, // the label price on screen, so the next one counts from it
  own: { cardId: null, points: [] }, // the sold prices you typed in for the card on screen ([{ grade, day, gbp }])
  editingOwn: false, // the label price's "Your price" form is open
};

function current() {
  const match = state.matches[state.selected];
  return { match, details: state.details[match.product_id] };
}

/** A grade's Pulse price; lookups saved before a grade was added have none, so it reads as missing. */
function priceOf(details, grade) {
  return details.prices[grade] || { value: null, lowData: false, lastSold: null };
}

// Conditions you can price at. Raw sales rarely separate Mint from Near Mint, so Mint is priced from NM sales.
const UI_CONDITIONS = ['mint', 'nm', 'lp', 'mp', 'hp'];
const COND_LABEL = { mint: 'Mint', ...C.GRADE_LABELS };
const COND_NAME = { mint: 'Mint', ...C.CONDITION_NAMES };
const pricedAs = (cond) => (cond === 'mint' ? 'nm' : cond);

/** Your sold prices still in use for the card on screen: { nm: { gbp, day }, ... }. */
function ownNow() {
  const m = state.matches[state.selected];
  return m && state.own.cardId === C.withGrade(m.product_id, null, null) ? C.currentOwnPrices(state.own.points) : {};
}

/** Reads the sold prices you typed in for a card, unless they're the ones already loaded. */
async function loadOwn(match) {
  const cardId = C.withGrade(match.product_id, null, null);
  if (state.own.cardId === cardId) return;
  try {
    state.own = { cardId, points: await call(api.ownList, cardId) };
  } catch (err) {
    state.own = { cardId, points: [] };
  }
}

/**
 * A company's slab values for this card, grades 10 to 5: yours, else its saved eBay sales, else Pulse's.
 * - company: 'psa' or 'ace'. Returns { 10: { value, source, count, day }, ... }.
 */
function slabsOf(details, company = 'psa') {
  const own = ownNow();
  return Object.fromEntries(G.SCENARIOS.map((g) => {
    const key = `${company}${g}`;
    const mine = own[key];
    return [g, mine ? { value: mine.gbp, source: 'own', count: 0, day: mine.day } : C.slabValue(details.sales, key, priceOf(details, key).value)];
  }));
}

/** The key a slab value has in the Numbers inputs: PSA grades as "8", ACE grades as "a8". */
const inputKey = (company, grade) => (company === 'ace' ? `a${grade}` : String(grade));

/** The raw price similar cards are compared on, for a condition's estimate: LP's for LP, NM's for Mint and NM. */
const pairedAs = (cond) => (cond === 'lp' ? 'lp' : 'nm');
const pairsKey = (cond, grade) => `${pairedAs(cond)}:${grade}`;

/**
 * A condition's label price from a price found for it, rounded: your sold price, else the eBay suggestion, else Pulse's.
 * - Returns { value, from: 'own' | 'ebay' | 'pulse' | null, own: { gbp, day } when from is 'own' }.
 */
function knownLabel(sell, details, cond) {
  const own = ownNow()[pricedAs(cond)];
  if (own) return { value: C.roundLabel(own.gbp), from: 'own', own };
  const chosen = sell[pricedAs(cond)];
  if (chosen.suggested !== null) return { value: chosen.suggested, from: 'ebay' };
  const pulse = priceOf(details, pricedAs(cond)).value;
  return pulse ? { value: C.roundLabel(pulse), from: 'pulse' } : { value: null, from: null };
}

/**
 * A raw price for a condition estimated from the card's PSA values (Grading.estimateRaw), or null.
 * - Uses the similar cards loadPairs fetched; each part also says where they came from (scope 'set' or 'era').
 */
function estimateFor(details, cond) {
  const grades = G.CONDITION_GRADES[cond];
  if (!grades) return null;
  const found = details.pairs || {};
  const slabs = slabsOf(details);
  const estimate = G.estimateRaw({
    condition: cond,
    values: Object.fromEntries(G.SCENARIOS.map((g) => [g, slabs[g].value])),
    pairs: Object.fromEntries(grades.map((g) => [g, (found[pairsKey(cond, g)] || {}).pairs || []])),
  });
  if (!estimate) return null;
  return { ...estimate, parts: estimate.parts.map((p) => ({ ...p, scope: found[pairsKey(cond, p.grade)].scope, own: slabs[p.grade].source === 'own' })) };
}

/**
 * A condition's label price: one found for it (knownLabel), else an estimate from the card's PSA values.
 * - An estimate has from 'estimate' and carries { value, parts } as `estimate`.
 * - Mint that its PSA 10 and 9 can't estimate takes NM's estimate, marked asNm, as it takes NM's price otherwise.
 */
function labelFor(sell, details, cond) {
  const known = knownLabel(sell, details, cond);
  if (known.value !== null) return known;
  const estimate = estimateFor(details, cond);
  if (estimate) return { value: C.roundLabel(estimate.value), from: 'estimate', estimate };
  if (cond === 'mint') {
    const nm = labelFor(sell, details, 'nm');
    if (nm.from === 'estimate') return { ...nm, asNm: true };
  }
  return known;
}

/** Whether similar cards' prices are still on their way for a condition's estimate. */
function estimating(details, cond) {
  const found = details.pairs || {};
  return (G.CONDITION_GRADES[cond] || []).some((g) => found[pairsKey(cond, g)] === null);
}

/** Everything the result panels show, worked out from the current card, condition and your edits. */
function computeView() {
  const { match, details } = current();
  const sell = Object.fromEntries(C.CONDITIONS.map((c) => [c, C.sellComps(details.sales, match, c)]));
  const chosen = sell[pricedAs(state.condition)];
  const labels = Object.fromEntries(UI_CONDITIONS.map((c) => [c, labelFor(sell, details, c)]));
  const label = labels[state.condition];
  const slabsBy = Object.fromEntries(Object.keys(G.COMPANIES).map((co) => [co, slabsOf(details, co)]));
  const saved = Object.fromEntries(Object.entries(slabsBy).flatMap(([co, slabs]) => G.SCENARIOS.map((g) => [inputKey(co, g), slabs[g].value])));
  const inputs = { raw: label.value, ...saved, ...(state.gradeInputs || {}) };
  const valuesBy = Object.fromEntries(Object.keys(G.COMPANIES).map((co) => [co, Object.fromEntries(G.SCENARIOS.map((g) => [g, inputs[inputKey(co, g)] ?? null]))]));
  // Each company and condition at the condition's own raw price; the one you're on uses your edited raw price.
  const ladders = Object.fromEntries(Object.keys(G.COMPANIES).map((co) => [co, Object.fromEntries(Object.keys(G.CONDITION_GRADES).map((c) => [c, G.conditionCheck({
    rawGbp: c === state.condition ? inputs.raw : labels[c].value,
    values: valuesBy[co],
    gbpPerUsd: state.fx.rate,
    condition: c,
    company: co,
    aceSelect: state.aceSelect,
  })]))]));
  return { match, details, sell, chosen, labels, label, slabs: slabsBy.psa, slabsBy, inputs, valuesBy, ladders };
}

// ---------- Theme ----------

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

/** Applies a theme choice ('light', 'dark' or 'system', which follows macOS) and remembers it. */
function applyTheme(choice) {
  prefs.set('theme', choice);
  const dark = choice === 'dark' || (choice === 'system' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  for (const b of document.querySelectorAll('[data-theme-choice]')) {
    b.classList.toggle('on', b.dataset.themeChoice === choice);
    b.setAttribute('aria-checked', String(b.dataset.themeChoice === choice));
  }
}

// ---------- Pulse ----------
// Prices, search and history come from Pulse's official connector, which the top-bar button connects.
// The scanner still uses Pulse's own website session, signed in separately when a scan asks for it.

function setPulse(connected, text) {
  state.signedIn = connected;
  const btn = $('pulse-status');
  btn.className = `pill ${connected ? 'ok' : 'need'}`;
  btn.textContent = connected ? 'Pulse connected' : text || 'Connect Pulse';
  btn.title = connected ? "Connected to Pulse's official connector. Click to disconnect." : 'Sign in to Pulse in your browser and approve TCG Portal';
  btn.disabled = false;
}

async function refreshPulse() {
  try {
    setPulse((await call(api.connectorStatus)).connected);
  } catch (err) {
    setPulse(false);
  }
}

/** Connects Pulse's connector in your browser, or disconnects it when it's already connected. */
async function signIn() {
  if (state.signedIn) {
    if (window.confirm('Disconnect TCG Portal from Pulse? You can connect again any time.')) {
      await call(api.connectorSignOut);
      setPulse(false);
    }
    return;
  }
  const btn = $('pulse-status');
  btn.textContent = 'Approve TCG Portal in your browser…';
  btn.disabled = true;
  try {
    await call(api.connectorSignIn);
    setPulse(true);
    setStatus('Connected to Pulse.');
  } catch (err) {
    setPulse(false);
    setStatus(err.message, 'error');
  }
}

/** Signs in to Pulse's website for the scanner, from the button a scan error offers. */
async function scannerSignIn() {
  setStatus('Sign in to Pulse in the window that opened…', 'busy');
  try {
    const ok = await call(api.pulseSignIn);
    if (ok) setStatus('Signed in for scanning. Scan again.');
    else setStatus('Not signed in for scanning.', 'error');
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

async function loadFx() {
  try {
    state.fx = await call(api.fx);
  } catch (err) {
    /* keep the fallback */
  }
  $('fx').textContent = `$1 = £${state.fx.rate.toFixed(3)}${state.fx.source === 'ECB' ? ' (ECB)' : ' (estimate)'}`;
}

// ---------- Sources ----------

let stream = null;
let windows = [];

function setSource(src) {
  state.source = src;
  prefs.set('source', src);
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.source === src);
  for (const b of document.querySelectorAll('.source-body')) b.hidden = b.dataset.for !== src;
  if (src === 'camera') startCamera();
  else stopCamera();
  if (src === 'window') loadWindows();
  if (src === 'search') $('search-input').focus();
}

/** Replaces the camera preview with why it isn't working, plus ways to fix it. */
function showCameraProblem(reason) {
  const empty = $('camera-empty');
  empty.hidden = false;
  fill(empty, h('div', { class: 'camera-problem' },
    h('strong', null, 'Camera unavailable'),
    h('span', null, reason),
    h('div', { class: 'row' },
      h('button', { class: 'btn ghost small', type: 'button', onclick: () => { stopCamera(); startCamera(); } }, 'Try again'),
      h('button', { class: 'btn ghost small', type: 'button', onclick: () => api.openCameraSettings() }, 'Camera settings'))));
}

async function startCamera() {
  if (stream) return;
  const empty = $('camera-empty');
  empty.hidden = false;
  $('camera-select').hidden = true;
  fill(empty, 'Starting camera...');
  const access = await api.askCamera();
  if (access.ok && access.value === false) {
    showCameraProblem('macOS has not given this app camera access. Turn on Electron under Camera in System Settings, then try again. If it is not listed, quit TCG Portal and start it with npm start, not from inside another app.');
    return;
  }
  const deviceId = prefs.get('cameraId', null);
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (err) {
    try {
      // The saved camera may be gone (an iPhone out of range); fall back to any camera.
      stream = await navigator.mediaDevices.getUserMedia({ video: true });
    } catch (err2) {
      const reason = err2.name === 'NotFoundError' ? 'No camera found. Connect one, or bring your iPhone near the Mac for Continuity Camera.'
        : err2.name === 'NotReadableError' ? 'Another app is using the camera. Close it and try again.'
          : `${err2.name}: ${err2.message}`;
      showCameraProblem(reason);
      return;
    }
  }
  if (state.source !== 'camera') return stopCamera();
  $('camera-video').srcObject = stream;
  empty.hidden = true;
  const cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const sel = $('camera-select');
  sel.replaceChildren(...cameras.map((d) => h('option', { value: d.deviceId }, d.label || 'Camera')));
  sel.hidden = cameras.length < 2;
  const active = stream.getVideoTracks()[0];
  if (active) sel.value = active.getSettings().deviceId;
}

function stopCamera() {
  if (!stream) return;
  for (const t of stream.getTracks()) t.stop();
  stream = null;
  $('camera-video').srcObject = null;
}

/** The camera's current frame as base64 JPEG. */
function grabCamera() {
  const video = $('camera-video');
  if (!stream || !video.videoWidth) throw new Error("The camera isn't ready yet.");
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
}

async function loadWindows() {
  try {
    const res = await call(api.captureSources);
    $('screen-warning').hidden = res.access === 'granted';
    windows = res.sources;
    const wanted = prefs.get('windowName', null);
    const sel = $('window-select');
    sel.replaceChildren(
      h('option', { value: '' }, windows.length ? 'Choose a window...' : 'No windows found'),
      ...windows.map((w) => h('option', { value: w.id }, w.name)),
    );
    const keep = windows.find((w) => w.name === wanted);
    sel.value = keep ? keep.id : '';
    showWindowPreview();
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

function showWindowPreview() {
  const w = windows.find((x) => x.id === $('window-select').value);
  const img = $('window-preview');
  img.hidden = !(w && w.thumb);
  if (w && w.thumb) img.src = w.thumb;
  const empty = $('window-empty');
  empty.hidden = Boolean(w && w.thumb);
  empty.textContent = w ? 'No preview. Is the window minimised?' : 'Pick a window below';
}

// ---------- Lookups ----------

async function runLookup(task) {
  if (state.busy) return;
  state.busy = true;
  setBusy(true);
  try {
    await task();
  } catch (err) {
    if (err.scanner) {
      setStatus("Pulse's scanner needs you signed in to Pulse's website.", 'error', { label: 'Sign in for scanning', onclick: scannerSignIn });
    } else if (err.status === 401) {
      setPulse(false);
      setStatus(err.message || 'Connect Pulse first (top right).', 'error', { label: 'Connect Pulse', onclick: signIn });
    } else {
      setStatus(err.message, 'error');
    }
  } finally {
    state.busy = false;
    setBusy(false);
  }
}

/** Recognises the card in a JPEG with Pulse's scanner. A 401 here means its website session needs signing in. */
async function scanImage(base64) {
  try {
    return await call(api.scan, base64);
  } catch (err) {
    if (err.status === 401) err.scanner = true;
    throw err;
  }
}

function setBusy(busy) {
  for (const id of ['scan-camera', 'scan-window']) $(id).disabled = busy;
  $('search-form').querySelector('button').disabled = busy;
}

function scanCamera() {
  return runLookup(async () => {
    setStatus('Scanning...', 'busy');
    const matches = await scanImage(grabCamera());
    await showMatches(matches, {}, 'camera scan');
  });
}

function scanWindow() {
  return runLookup(async () => {
    const id = $('window-select').value;
    if (!id) throw new Error('Pick a window to scan first.');
    setStatus('Capturing the window...', 'busy');
    const image = await call(api.captureWindow, id);
    setStatus('Scanning...', 'busy');
    await showMatches(await scanImage(image), {}, 'window scan');
  });
}

function searchText(text) {
  return runLookup(async () => {
    setStatus(`Searching "${text}"...`, 'busy');
    const results = await call(api.search, text);
    const slugs = Object.fromEntries(results.filter((r) => r.slug).map((r) => [r.match.product_id, r.slug]));
    await showMatches(results.map((r) => r.match), slugs, `search "${text}"`);
  });
}

async function showMatches(matches, slugs, how) {
  if (!matches.length) {
    setStatus(how.startsWith('search') ? 'No cards match that search.' : 'No card recognised. Fill the frame with one card and try again.', 'error');
    return;
  }
  Object.assign(state, { matches, slugs: { ...slugs }, details: {}, condition: 'nm', savedAt: null, showAllMatches: false, buy: { ask: null, extra: state.buy.extra } });
  syncBuyForm();
  state.lookup = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: new Date().toISOString(), how };
  await selectMatch(0);
  setStatus(`${how[0].toUpperCase()}${how.slice(1)} at ${new Date().toLocaleTimeString('en-GB')}`);
}

/** Shows one of the lookup's matches, fetching its prices the first time. */
async function selectMatch(i) {
  Object.assign(state, { selected: i, gradeInputs: null, showAllSales: false, trendSeries: null, editingOwn: false });
  const match = state.matches[i];
  if (!state.details[match.product_id]) {
    renderLoading(match);
    setStatus('Fetching prices from Pulse...', 'busy');
    const d = await call(api.details, match);
    state.details[match.product_id] = d;
    if (d.slug) state.slugs[match.product_id] = d.slug;
    setStatus('');
  }
  await loadOwn(match);
  render();
  saveLookup();
}

// ---------- History ----------

let saveTimer = null;

/** Saves the lookup being shown (debounced), so its history row follows your condition and grading edits. */
function saveLookup() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!state.lookup || !state.matches.length) return;
    const v = computeView();
    const m = v.match;
    const entry = {
      id: state.lookup.id,
      at: state.lookup.at,
      how: state.lookup.how,
      productId: C.withGrade(m.product_id, null, null),
      card: { name: m.card_name, set: m.set_name, number: m.card_number, language: m.language, variant: C.variantOf(m.product_id), edition: C.editionOf(m.product_id) },
      condition: state.condition,
      labelPrice: v.label.value,
      labelFrom: v.label.from,
      salesUsed: v.chosen.basis,
      lastSold: v.chosen.last ? { gbp: v.chosen.last.gbp, date: v.chosen.last.date } : null,
      pulsePrice: priceOf(v.details, pricedAs(state.condition)).value,
      psa10: v.slabs[10].value,
      snapshot: { matches: state.matches, selected: state.selected, slugs: state.slugs, details: { [m.product_id]: v.details }, gradeInputs: state.gradeInputs, buy: state.buy },
    };
    const res = await api.historyUpsert(entry);
    if (res.ok) {
      // The store returns just this row; the list keeps only light rows, newest first.
      const i = state.history.findIndex((e) => e.id === res.value.id);
      if (i >= 0) state.history[i] = res.value;
      else state.history.unshift(res.value);
      renderHistory();
    }
  }, 400);
}

/** Reopens a saved lookup, reading its snapshot from the store. */
async function openSaved(row) {
  const res = await api.historyGet(row.id);
  const entry = res.ok ? res.value : null;
  if (!entry || !entry.snapshot) {
    setStatus("Couldn't open that lookup.", 'error');
    return;
  }
  const s = entry.snapshot;
  Object.assign(state, {
    matches: s.matches,
    selected: s.selected,
    slugs: s.slugs || {},
    details: s.details || {},
    condition: entry.condition,
    gradeInputs: s.gradeInputs || null,
    showAllSales: false,
    trendSeries: null,
    editingOwn: false,
    showAllMatches: false,
    buy: s.buy || { ask: null, extra: null },
    lookup: { id: entry.id, at: entry.at, how: entry.how },
  });
  syncBuyForm();
  const m = state.matches[state.selected];
  state.savedAt = (state.details[m.product_id] && state.details[m.product_id].fetchedAt) || entry.at;
  await loadOwn(m);
  render();
  setStatus('');
}

function refreshSaved() {
  runLookup(async () => {
    const m = state.matches[state.selected];
    delete state.details[m.product_id];
    state.savedAt = null;
    await selectMatch(state.selected);
  });
}

function renderHistory() {
  $('history-count').textContent = state.history.length ? String(state.history.length) : '';
  const q = $('history-filter').value.trim().toLowerCase();
  const items = state.history.filter((e) => !q || `${e.card.name} ${e.card.set || ''} ${e.card.number || ''}`.toLowerCase().includes(q));
  const list = $('history-list');
  if (!items.length) {
    fill(list, h('li', { class: 'history-empty' }, state.history.length ? 'No matches.' : 'Cards you price appear here, ready to export as a price list.'));
    return;
  }
  fill(list,
    items.map((e) =>
      h('li', { class: state.lookup && e.id === state.lookup.id ? 'active' : '', title: 'Open this lookup', onclick: () => openSaved(e) },
        h('span', { class: 'h-name' }, e.card.name),
        h('span', { class: 'h-price' }, fmtLabel(e.labelPrice)),
        h('span', { class: 'h-meta' }, [e.card.number, (COND_LABEL[e.condition] || e.condition).toUpperCase(), fmtWhen(e.at)].filter(Boolean).join(' · ')))));
}


// ---------- Rendering ----------

const SALES_SHOWN = 8;
// Each page's inspector tabs: Buy shows the market evidence, Grade the numbers behind grading.
const PAGE_TABS = { buy: ['market', 'trends'], grade: ['grading', 'tiers', 'trends'] };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** A profit in whole pounds with its sign, for the ladder ("+£6", "−£42"). */
const wholeGbp = (n) => `£${Math.round(n).toLocaleString('en-GB')}`;
const signedWhole = (n) => `${n < 0 ? '−' : '+'}£${Math.abs(Math.round(n)).toLocaleString('en-GB')}`;
const gradeRange = ([high, low]) => `PSA ${low}–${high}`;
const anOr = (grade) => (grade === 8 ? 'an' : 'a'); // "an 8", "a 10"

function hasResult() {
  const m = state.matches[state.selected];
  return Boolean(m && state.details[m.product_id]);
}

/** The card's picture; click it to see it larger. A grey card while there's none. */
function cardImage(match) {
  if (!match.image_url) return h('div', { class: 'card-img' });
  return h('img', { class: 'card-img', src: match.image_url, alt: match.card_name, title: 'Click to see it larger', onclick: () => showPicture(match) });
}

function showPicture(match) {
  openDialog(match.card_name, [
    h('p', { class: 'dialog-text' }, C.describeMatch(match)),
    h('img', { class: 'card-big', src: match.image_url, alt: match.card_name }),
  ], [{ label: 'Close', primary: true }]);
}

const picturesAsked = new Set();

/**
 * Fetches the picture for a card that has none (Pulse's connector has no pictures, so searched cards come without),
 * then shows it and saves it with the lookup.
 */
function loadPicture(match) {
  const slug = state.slugs[match.product_id];
  if (match.image_url || !slug || picturesAsked.has(slug)) return;
  picturesAsked.add(slug);
  call(api.cardImage, slug).then((url) => {
    if (!url) return;
    match.image_url = url;
    if (!hasResult() || current().match !== match) return;
    const old = document.querySelector('#card-head .card-img');
    if (old) old.replaceWith(cardImage(match));
    saveLookup();
  }).catch(() => {});
}

/** Switches the centre and the inspector between the empty state and a card. */
function showResult(on) {
  $('empty').hidden = on;
  $('result').hidden = !on;
  $('inspector-empty').hidden = on;
  document.querySelector('.inspector').classList.toggle('idle', !on);
  showTab(state.tabs[state.page]);
}

function showTab(tab) {
  const tabs = PAGE_TABS[state.page];
  const shown = tabs.includes(tab) ? tab : tabs[0];
  state.tabs[state.page] = shown;
  prefs.set(`${state.page}Tab`, shown);
  const visible = !$('result').hidden;
  for (const b of document.querySelectorAll('.itab')) b.classList.toggle('on', b.dataset.tab === shown);
  for (const p of document.querySelectorAll('.ipanel')) p.hidden = !visible || p.dataset.tab !== shown;
  if (visible && shown === 'trends' && state.trendsStale && hasResult()) renderTrends(computeView());
}

/** Switches between the Buy page (price it, check an asking price) and the Grade page (whether, and where, to grade). */
function showPage(page) {
  state.page = page === 'grade' ? 'grade' : 'buy';
  prefs.set('page', state.page);
  document.body.dataset.page = state.page;
  for (const b of document.querySelectorAll('.pages [data-page]')) {
    const on = b.dataset.page === state.page;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  showTab(state.tabs[state.page]);
}

let priceFrame = 0;

/** Shows a label price, counting from the one on screen so a change reads as a change. */
function countTo(el, value) {
  const from = state.shownPrice;
  state.shownPrice = value;
  cancelAnimationFrame(priceFrame);
  const done = () => { el.textContent = value === null ? '–' : fmtLabel(value); };
  if (value === null || from === null || from === value || reducedMotion()) return done();
  el.textContent = fmtLabel(Math.round(from));
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / 320);
    if (t >= 1) return done();
    el.textContent = fmtLabel(Math.round(from + (value - from) * (1 - (1 - t) ** 3)));
    priceFrame = requestAnimationFrame(step);
  };
  priceFrame = requestAnimationFrame(step);
}

// The condition switch and the ladder are built once and updated in place, so their changes can animate.
const condEls = {};
const ladderEls = { rungs: {} };

function buildConditions() {
  fill($('conditions'), UI_CONDITIONS.map((c, i) => {
    const count = h('small', null, ' ');
    const el = h('button', {
      type: 'button',
      role: 'radio',
      class: 'cond',
      title: c === 'mint' ? 'Mint: priced from NM sales' : COND_NAME[c],
      onclick: () => setCondition(c),
    }, COND_LABEL[c], h('kbd', null, String(i + 1)), count);
    condEls[c] = { el, count };
    return el;
  }));
}

function buildLadder() {
  ladderEls.lo = h('span', { class: 'lo' });
  ladderEls.hi = h('span', { class: 'hi' });
  const rows = Object.entries(G.CONDITION_GRADES).map(([c, grades]) => {
    const raw = h('span', null, ' ');
    const pill = h('span', { class: 'pill-v none' }, '…');
    const sub = h('span', { class: 'sub' });
    // The higher grade is labelled above the line and the lower below, so the two labels never collide.
    const pts = Object.fromEntries(grades.map((g, i) => {
      const value = h('span', { class: 'v' });
      const chev = h('span', { class: 'chev' });
      const co = h('span', null, 'PSA');
      const el = h('div', { class: `pt gone${i === 1 ? ' below' : ''}` }, h('span', { class: 'dm' }), chev, h('span', { class: 'pt-t' }, co, ` ${g} `, value));
      return [g, { el, value, chev, co }];
    }));
    const el = h('div', {
      class: 'rung',
      role: 'button',
      tabindex: '0',
      title: `Price and grade it as ${COND_NAME[c]}`,
      onclick: () => setCondition(c),
      onkeydown: (e) => { if (e.key === 'Enter') setCondition(c); },
    },
    h('div', { class: 'rung-name' }, h('b', null, COND_LABEL[c]), h('span', null, gradeRange(grades)), raw),
    h('div', { class: 'track' }, h('div', { class: 'band' }), h('div', { class: 'be' }), grades.map((g) => pts[g].el)),
    h('div', { class: 'rung-call' }, pill, sub));
    ladderEls.rungs[c] = { el, raw, pill, sub, pts };
    return el;
  });
  fill($('ladder'),
    h('div', { class: 'lad-axis' }, h('span'), h('div', { class: 'lad-scale' }, ladderEls.lo, h('span', null, 'Break-even after the fee'), ladderEls.hi), h('span')),
    rows);
}

function renderLoading(match) {
  showResult(true);
  fill($('card-head'),
    cardImage(match),
    h('div', null, h('div', { class: 'card-name' }, match.card_name), h('div', { class: 'card-sub' }, C.describeMatch(match))),
    h('div', { class: 'price none' }, h('div', { class: 'price-label' }, 'Fetching prices'), h('span', { class: 'sk sk-price' })));
  for (const { count } of Object.values(condEls)) count.textContent = ' ';
  for (const id of ['verdict', 'buy-verdict']) {
    $(id).className = 'verdict';
    fill($(id), h('span', { class: 'sk sk-line short' }));
  }
  for (const id of ['buy-table', 'buy-psa', 'where-cards']) fill($(id));
  $('ladder').classList.add('loading');
  for (const r of Object.values(ladderEls.rungs)) {
    r.el.classList.remove('on');
    r.raw.textContent = ' ';
    r.pill.className = 'pill-v none';
    r.pill.textContent = '…';
    r.sub.textContent = '';
  }
  for (const id of ['panel-market', 'panel-grading', 'panel-tiers', 'panel-trends']) {
    fill($(id), h('span', { class: 'sk sk-line short' }), Array.from({ length: 5 }, () => h('span', { class: 'sk sk-row' })));
  }
}

function render() {
  showResult(true);
  const v = computeView();
  renderHead(v);
  renderConditions(v);
  renderBuy(v);
  renderWhere(v);
  renderLadder(v);
  renderMarket(v);
  renderGrading(v);
  renderTiers(v);
  renderTrends(v);
  renderHistory();
  loadPairs(v);
}

let pairsTimer = null;

/**
 * For each of Mint, NM and LP with no price, fetches similar cards' raw and PSA prices at the grades it maps to,
 * so estimateFor can work its price out; redraws as they arrive. The condition on screen also gets them when its
 * Pulse price rests on few sales, so the Buy page can check that price against them.
 * - details.pairs[key] is null while loading. A slab value outside the price range a fetch covered fetches again.
 */
function loadPairs(v) {
  const d = v.details;
  d.pairs = d.pairs || {};
  const pid = v.match.product_id;
  for (const [cond, grades] of Object.entries(G.CONDITION_GRADES)) {
    const known = knownLabel(v.sell, d, cond);
    const thin = cond === state.condition && known.from === 'pulse' && priceOf(d, pricedAs(cond)).lowData;
    if (known.value !== null && !thin) continue;
    for (const g of grades) {
      const value = v.slabs[g].value;
      const key = pairsKey(cond, g);
      const have = d.pairs[key];
      if (!(value > 0) || have === null || (have && value >= have.min && value <= have.max)) continue;
      d.pairs[key] = null;
      call(api.pairs, v.match, d.rarity || null, g, pairedAs(cond), value)
        .then((res) => { d.pairs[key] = res; })
        .catch(() => { d.pairs[key] = { scope: null, min: value, max: value, pairs: [] }; })
        .finally(() => {
          if (!hasResult() || current().match.product_id !== pid) return;
          clearTimeout(pairsTimer);
          pairsTimer = setTimeout(redrawWhenIdle, 80);
        });
    }
  }
}

/** Redraws after data arrives, waiting while you type in a field it would replace. */
function redrawWhenIdle() {
  const typing = document.activeElement && document.activeElement.closest('#result input, .inspector input');
  if (typing) {
    pairsTimer = setTimeout(redrawWhenIdle, 400);
    return;
  }
  render();
  saveLookup();
}

function setCondition(c) {
  if (!hasResult()) return;
  Object.assign(state, { condition: c, gradeInputs: null, showAllSales: false, trendSeries: null, editingOwn: false });
  render();
  saveLookup();
}

function nextMatch() {
  if (state.matches.length < 2) return;
  runLookup(() => selectMatch((state.selected + 1) % state.matches.length));
}

function copyPrice() {
  if (!hasResult()) return;
  const { label } = computeView();
  if (label.value === null) return;
  navigator.clipboard.writeText(fmtLabel(label.value));
  setStatus(`Copied ${fmtLabel(label.value)}`);
  const btn = $('copy');
  if (!btn) return;
  btn.firstChild.textContent = 'Copied';
  setTimeout(() => { btn.firstChild.textContent = 'Copy price'; }, 1200);
}

function priceBlock({ label, chosen, details, match }) {
  const name = COND_LABEL[state.condition];
  const soldAs = C.GRADE_LABELS[pricedAs(state.condition)];
  const pulse = priceOf(details, pricedAs(state.condition)).value;
  const value = h('div', { class: 'price-value' });
  let cls = 'price';
  let title = `${name} label price`;
  let note;
  if (label.from === 'own') {
    note = `Your ${state.condition === 'mint' ? 'NM ' : ''}sold price, ${money(label.own.gbp)} on ${fmtDate(label.own.day)}, rounded`
      + (pulse ? `. Pulse: ${money(pulse)}` : '');
  } else if (label.from === 'estimate') {
    cls += ' fallback';
    title = `${name} label price, estimated`;
    const parts = label.estimate.parts;
    note = `${label.asNm ? "NM's estimate: s" : 'S'}imilar cards sell raw for ${parts.map((p) => `${pct(p.share)} of PSA ${p.grade}`).join(' and ')}. Pulse has no ${soldAs} price.`;
  } else if (label.from === 'ebay') {
    note = `Median of ${plural(chosen.basis, `${state.condition === 'mint' ? 'NM ' : ''}eBay sale`)}`
      + (chosen.basis > 1 ? ` · ${wholeGbp(chosen.low)} to ${wholeGbp(chosen.high)}` : '');
  } else if (label.from === 'pulse') {
    note = `Pulse's ${soldAs} market price, rounded`;
  } else {
    cls += ' none';
    title = name;
    note = noPriceNote(details, state.condition);
  }
  countTo(value, label.value);
  return h('div', { class: cls },
    h('div', { class: 'price-label' }, title),
    value,
    h('div', { class: 'price-note' }, note),
    marketHint(details, pricedAs(state.condition), chosen.sales),
    h('div', { class: 'price-links' },
      h('a', { href: C.ungradedUrl(match), target: '_blank', title: 'Sold copies of this card on Ungraded, in every condition, in your browser' }, 'Ungraded sold \u2197'),
      h('a', { href: C.cardLadderUrl(match, pricedAs(state.condition)), target: '_blank', title: `${soldAs} sales on Card Ladder, in your browser` }, 'Card Ladder \u2197')),
    state.editingOwn ? ownForm(label, soldAs)
      : h('div', { class: 'price-actions' },
        label.value === null ? null : h('button', { id: 'copy', class: 'btn small', type: 'button', onclick: copyPrice }, 'Copy price', h('kbd', null, 'C')),
        label.value === null ? null : h('button', { class: 'btn small', type: 'button', onclick: boughtIt, title: 'Log what you paid for this card' }, 'Bought it'),
        h('button', { class: 'btn small', type: 'button', onclick: editOwn, title: 'Price this condition from a sold price you found, such as one on Ungraded' }, 'Your price', h('kbd', null, 'E'))));
}

/** Puts the asking price, postage and margin in state into the Buy form. */
function syncBuyForm() {
  $('buy-ask').value = state.buy.ask === null ? '' : String(state.buy.ask);
  $('buy-extra').value = state.buy.extra === null ? '' : String(state.buy.extra);
  $('buy-margin').value = String(Math.round(state.margin * 100));
}

/** Reads the Buy form as you type and rechecks; the asking price is kept with the lookup, the margin for next time. */
function onBuyInput() {
  const read = (id) => {
    const n = Number($(id).value);
    return $(id).value === '' || !(n >= 0) ? null : n;
  };
  state.buy = { ask: read('buy-ask'), extra: read('buy-extra') };
  const margin = read('buy-margin');
  if (margin !== null && margin < 100) {
    state.margin = margin / 100;
    prefs.set('buyMargin', state.margin);
  }
  if (!hasResult()) return;
  renderBuy(computeView());
  saveLookup();
}

/** Why a condition has no label price, and what would give it one. */
function noPriceNote(details, cond) {
  const grades = G.CONDITION_GRADES[cond];
  if (!grades) return 'Pulse has no price for this yet.';
  if (estimating(details, cond)) return 'No price on Pulse. Estimating one from its PSA prices\u2026';
  const slabs = slabsOf(details);
  if (!grades.some((g) => slabs[g].value)) return `No price on Pulse. Add a PSA ${grades.join(' or ')} price under Numbers, on the Grade page, to estimate one.`;
  return `No price on Pulse, and too few similar cards with PSA ${grades.join(' or ')} prices to estimate one.`;
}

/** The form that takes a sold price you found for the condition on screen (Mint shares NM's). */
function ownForm(label, soldAs) {
  const own = label.from === 'own' ? label.own : null;
  const input = h('input', {
    id: 'own-input',
    class: 'input',
    type: 'number',
    min: '0',
    step: '0.01',
    'aria-label': `${soldAs} sold price in pounds`,
    value: own ? String(own.gbp) : '',
    onkeydown: (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation(); // Esc closes the form rather than reaching the window's keys
      closeOwn();
    },
  });
  return h('form', { class: 'own-form', onsubmit: saveOwn },
    h('label', { for: 'own-input' }, `A ${soldAs} sold price you found`),
    h('div', { class: 'own-row' },
      h('span', { class: 'own-cur' }, '£'),
      input,
      h('button', { class: 'btn small primary', type: 'submit' }, 'Use'),
      h('button', { class: 'btn ghost small', type: 'button', onclick: closeOwn }, 'Cancel')),
    own ? h('button', { class: 'link-btn', type: 'button', onclick: clearOwn }, "Go back to Pulse's price") : null,
    h('p', { class: 'own-hint' }, `Used for ${C.OWN_DAYS} days and saved with the card's price record.`));
}

function editOwn() {
  if (!hasResult()) return;
  state.editingOwn = true;
  renderHead(computeView());
  const input = $('own-input');
  input.focus();
  input.select();
}

function closeOwn() {
  state.editingOwn = false;
  renderHead(computeView());
}

function saveOwn(e) {
  e.preventDefault();
  const value = Number($('own-input').value);
  if (!(value > 0)) {
    setStatus('Type the sold price in pounds, such as 118 or 118.50.', 'error');
    return;
  }
  const grade = pricedAs(state.condition);
  changeOwn((cardId) => call(api.ownSet, cardId, grade, value), `Pricing ${C.GRADE_LABELS[grade]} from your sold price of ${money(value)}.`);
}

function clearOwn() {
  const grade = pricedAs(state.condition);
  changeOwn((cardId) => call(api.ownClear, cardId, grade), `Back to Pulse's ${C.GRADE_LABELS[grade]} price.`);
}

/** Saves or clears a sold price you typed in (`write` answers with the card's prices), then reprices from it. */
async function changeOwn(write, done) {
  const cardId = C.withGrade(current().match.product_id, null, null);
  try {
    state.own = { cardId, points: await write(cardId) };
  } catch (err) {
    setStatus(err.message, 'error');
    return;
  }
  state.editingOwn = false;
  state.gradeInputs = null; // what was typed is saved now, so the saved prices take over
  const focused = document.activeElement && document.activeElement.id; // Tab moves on before this save lands
  render();
  if (focused && $(focused)) $(focused).focus();
  saveLookup();
  setStatus(done);
}

/**
 * The line under the price: Pulse's 30-day change and sales count for the card.
 * - Lookups saved before Comps used Pulse's connector have eBay sales instead; they compare the last 30 days with the 60 before.
 */
function marketHint(details, key, sales) {
  const m = details.market && details.market[key];
  if (m && m.change30 !== null) {
    const sold = m.sales30 === null ? '' : ` · ${plural(m.sales30, 'sale')}`;
    return h('div', { class: `price-trend ${T.changeDirection(m.change30)}` }, `${T.changeLabel(m.change30)} in 30 days${sold}`);
  }
  const p = T.periodMedians(sales, asOfTime(details), 30);
  if (p.change === null) return null;
  return h('div', { class: `price-trend ${T.changeDirection(p.change)}` }, `Sales ${T.changeLabel(p.change)} on the 60 days before`);
}

const MATCHES_SHOWN = 3; // other matches listed under "Not this card?" before "+N more"

function renderHead(v) {
  const { match } = v;
  const slug = state.slugs[match.product_id];
  const others = state.matches
    .map((m, i) => (i === state.selected ? null
      : h('button', { class: 'chip', type: 'button', title: 'Show this card instead', onclick: () => runLookup(() => selectMatch(i)) }, `${m.card_name} · ${C.describeMatch(m)}`)))
    .filter(Boolean);
  const hidden = state.showAllMatches ? 0 : others.length - MATCHES_SHOWN;
  const toggle = others.length > MATCHES_SHOWN
    ? h('button', { class: 'chip more', type: 'button', onclick: () => { state.showAllMatches = !state.showAllMatches; renderHead(computeView()); } }, hidden > 0 ? `+${hidden} more` : 'Fewer')
    : null;
  loadPicture(match);
  fill($('card-head'),
    cardImage(match),
    h('div', null,
      h('div', { class: 'card-name' }, match.card_name),
      h('div', { class: 'card-sub' }, C.describeMatch(match)),
      h('div', { class: 'card-meta' },
        slug ? h('a', { href: `https://pulsetcg.io/cards/${encodeURIComponent(slug)}`, target: '_blank' }, 'Open on Pulse') : null,
        state.savedAt ? h('span', { class: 'saved-note' }, `Prices from ${fmtWhen(state.savedAt)}`) : null,
        state.savedAt ? h('button', { class: 'btn ghost small', type: 'button', onclick: refreshSaved }, 'Refresh prices') : null),
      others.length ? h('div', { class: 'others' }, h('span', { class: 'others-label' }, 'Not this card?', h('kbd', null, 'N')), hidden > 0 ? others.slice(0, MATCHES_SHOWN) : others, toggle) : null),
    priceBlock(v));
}

function renderConditions({ sell, details }) {
  for (const c of UI_CONDITIONS) {
    const { el, count } = condEls[c];
    const on = c === state.condition;
    el.classList.toggle('active', on);
    el.setAttribute('aria-checked', String(on));
    const { value: price, from } = labelFor(sell, details, c);
    const mark = { own: ' · yours', estimate: ' · est.' }[from] || (c === 'mint' ? ' · NM' : '');
    count.textContent = price === null ? 'no price' : `${fmtLabel(price)}${mark}`;
  }
}

const LADDER_CALL = {
  worth: ['good', () => 'Grade it'],
  'top-only': ['maybe', (top) => `Only at ${top}`],
  not: ['bad', () => 'Skip'],
  unknown: ['none', () => 'No data'],
};

/** The Grade page's ladder: every condition's profit at its grades, for the company its switch is on. */
function renderLadder(v) {
  $('ladder').classList.remove('loading');
  const company = state.company;
  const co = G.COMPANIES[company];
  for (const b of document.querySelectorAll('[data-company]')) {
    const on = b.dataset.company === company;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  }
  const checks = Object.keys(G.CONDITION_GRADES).map((c) => v.ladders[company][c]);
  const scale = G.ladderScale(checks.flatMap((k) => k.grades.map((g) => k.profit[g])));
  ladderEls.lo.textContent = `−£${scale.toLocaleString('en-GB')} loss`;
  ladderEls.hi.textContent = `+£${scale.toLocaleString('en-GB')} profit`;

  for (const check of checks) {
    const r = ladderEls.rungs[check.condition];
    const [high, low] = check.grades;
    const on = check.condition === state.condition;
    r.el.classList.toggle('on', on);
    r.el.setAttribute('aria-pressed', String(on));
    r.raw.textContent = check.raw === null ? 'No raw price' : `Raw ${money(check.raw)}${v.labels[check.condition].from === 'estimate' && !(on && state.gradeInputs) ? ' est.' : ''}`;
    const [cls, text] = LADDER_CALL[check.verdict];
    r.pill.className = `pill-v ${cls}`;
    r.pill.textContent = text(`${co.name} ${high}`);
    const missing = check.grades.filter((g) => check.values[g] === null).map((g) => `no ${co.name} ${g} price`);
    r.sub.textContent = [`${check.tier} · ${money(check.fee)} fee`, ...missing].join(' · ');

    for (const g of check.grades) {
      const p = r.pts[g];
      p.co.textContent = co.name;
      const profit = check.profit[g];
      if (profit === null) {
        p.el.className = `pt gone${g === low ? ' below' : ''}`;
        p.el.style.left = '50%';
        p.value.textContent = '';
        continue;
      }
      const { x, pinned } = G.ladderPoint(profit, scale);
      // Hollow when the value rests on under 2 sales in 30 days (and you haven't typed your own).
      const slab = v.slabsBy[company][g];
      const estimate = slab.source === 'Pulse' && priceOf(v.details, `${company}${g}`).lowData && v.inputs[inputKey(company, g)] === slab.value;
      p.el.className = ['pt', profit >= 0 ? 'gain' : 'loss', g === low ? 'below' : '', estimate ? 'est' : '',
        pinned ? `pin-${pinned}` : '', x < 16 ? 'at-start' : x > 84 ? 'at-end' : ''].filter(Boolean).join(' ');
      p.el.style.left = `${x}%`;
      p.chev.textContent = pinned === 'left' ? '‹' : '›';
      p.value.textContent = signedWhole(profit);
    }
  }
}

/**
 * Where to grade the condition you're on: PSA through Black Label against ACE (G.compareCompanies), with a card each.
 * - Both are judged on the grades the condition usually gets, at the same raw price.
 */
function renderWhere(v) {
  const cond = state.condition;
  const name = COND_NAME[cond];
  const grades = G.CONDITION_GRADES[cond];
  $('ace-select').checked = state.aceSelect;
  const say = (cls, title, ...text) => {
    $('verdict').className = `verdict ${cls}`;
    fill($('verdict'), h('b', null, title), ' ', text);
  };
  if (!grades) {
    say('none', `${name} isn't judged for grading.`, 'Grades are mapped for Mint, NM and LP: press 1, 2 or 3.');
    fill($('where-cards'));
    return;
  }
  const [high, low] = grades;
  const checks = { psa: v.ladders.psa[cond], ace: v.ladders.ace[cond] };
  const cmp = G.compareCompanies(checks);
  const days = (check) => `${check.days.replace('-', '–')} days`;
  const nameOf = (company) => G.COMPANIES[company].name;
  const summary = (company) => {
    const check = checks[company];
    const at = check.grades.map((g) => (check.profit[g] === null ? `no ${nameOf(company)} ${g} price` : `${nameOf(company)} ${g} ${signedWhole(check.profit[g])}`));
    return h('span', { class: 'nw' }, `${at.join(', ')} (${check.tier}, ${money(check.fee)}, ${days(check)})`);
  };
  const raw = checks.psa.raw;
  if (raw === null) say('none', `No raw ${name} price.`, 'Type one under Your price, or under Numbers on the right.');
  else if (cmp.verdict === 'unknown') say('none', `No PSA or ACE ${low}–${high} prices for this card.`, 'Type what you find on Card Ladder or Pulse under Numbers, on the right.');
  else {
    const best = cmp.best && nameOf(cmp.best);
    const [cls, title] = {
      worth: ['good', `Grade it with ${best}.`],
      'top-only': ['maybe', `Only worth it if it gets ${best} ${high}.`],
      not: ['bad', 'Not worth grading.'],
    }[cmp.verdict];
    const ahead = cmp.by ? ` ${best} makes ${wholeGbp(cmp.by)} more a grade.` : '';
    say(cls, title, `${name} usually comes back ${low}–${high}. Against ${money(raw)} raw, after fees: `, summary('psa'), '; ', summary('ace'), `.${ahead}`);
  }
  fill($('where-cards'), Object.keys(checks).map((company) => {
    const check = checks[company];
    const co = G.COMPANIES[company];
    const pop = company === 'psa' ? v.details.pop : v.details.popAce;
    return h('div', { class: `where-card${cmp.best === company ? ` best ${cmp.verdict}` : ''}` },
      h('div', { class: 'wc-head' }, h('b', null, co.name), h('span', { class: 'muted' }, co.via ? `through ${co.via}, 5% off` : 'direct, in the UK')),
      h('div', { class: 'wc-tier' }, `${check.tier} tier · ${money(check.fee)} · ${days(check)}`),
      check.grades.map((g) => h('div', { class: 'wc-row' },
        h('span', null, `${co.name} ${g}`),
        h('span', { class: 'muted' }, check.values[g] === null ? 'no price' : money(check.values[g])),
        check.profit[g] === null ? h('span', { class: 'muted' }, '–') : h('b', { class: check.profit[g] >= 0 ? 'pos' : 'neg' }, signedWhole(check.profit[g])))),
      h('div', { class: 'wc-pop' }, pop ? `${pct(pop.gemRate)} of the ${pop.total.toLocaleString('en-GB')} ${co.name} graded got a 10` : `No ${co.name} population on Pulse`));
  }));
}

/**
 * The Buy page's check: the asking price you typed, with postage and fees, against the condition's price and your
 * margin (C.buyCheck); every condition's price for the same listing; and the PSA grades the condition maps to.
 */
function renderBuy(v) {
  const cond = state.condition;
  const name = COND_LABEL[cond];
  const value = v.label.value;
  const margin = pct(state.margin);
  const check = C.buyCheck({ ask: state.buy.ask, extra: state.buy.extra, value, margin: state.margin });
  const of = `the ${name} price of ${money(value)}`;
  const caveat = v.label.from === 'estimate' ? ` The ${name} price is an estimate from its PSA prices, below.`
    : v.label.from === 'pulse' && priceOf(v.details, pricedAs(cond)).lowData ? ` Pulse's ${name} price rests on under 2 sales in 30 days; the PSA prices below are a check on it.` : '';
  let say;
  if (!check) say = ['none', `No ${name} price to check against.`, ` ${noPriceNote(v.details, cond)}`];
  else if (check.verdict === null) say = ['none', `Pay up to ${money(check.maxPay)}`, ` for a ${margin} margin on ${of}${state.buy.extra > 0 ? `, after ${money(state.buy.extra)} postage and fees` : ''}. Type the asking price to check it.${caveat}`];
  else if (check.verdict === 'buy') say = ['good', 'Buy.', ` ${money(check.allIn)} all in is ${money(check.diff)} under ${of}: a ${pct(check.kept)} margin, against your ${margin}.${caveat}`];
  else if (check.verdict === 'thin') say = ['maybe', 'Thin margin.', ` ${money(check.allIn)} all in is ${money(check.diff)} under ${of}, a ${pct(check.kept)} margin. Pay up to ${money(check.maxPay)} for ${margin}.${caveat}`];
  else say = ['bad', 'Pass.', ` ${money(check.allIn)} all in is ${money(-check.diff)} over ${of}. Pay up to ${money(check.maxPay)} for a ${margin} margin.${caveat}`];
  $('buy-verdict').className = `verdict ${say[0]}`;
  fill($('buy-verdict'), h('b', null, say[1]), say[2]);

  const asked = state.buy.ask > 0;
  fill($('buy-table'),
    h('thead', null, h('tr', null, ['Condition', 'Price', asked ? 'Against your price' : null, `Pay up to, for ${margin}`].filter(Boolean).map((t) => h('th', null, t)))),
    h('tbody', null, UI_CONDITIONS.map((c) => {
      const l = v.labels[c];
      const k = C.buyCheck({ ask: state.buy.ask, extra: state.buy.extra, value: l.value, margin: state.margin });
      const mark = { own: 'yours', estimate: 'est.' }[l.from] || (c === 'mint' && l.value !== null ? 'as NM' : '');
      return h('tr', { class: c === cond ? 'on' : null, onclick: () => setCondition(c), title: `Price it as ${COND_NAME[c]}` },
        h('td', null, h('b', null, COND_LABEL[c])),
        h('td', null, l.value === null ? h('span', { class: 'muted' }, 'no price') : [fmtLabel(l.value), mark ? h('span', { class: 'muted' }, ` ${mark}`) : null]),
        asked ? h('td', null, k && k.diff !== null ? h('span', { class: k.diff >= 0 ? 'pos' : 'neg', title: `${pct(Math.abs(k.kept))} ${k.diff >= 0 ? 'under' : 'over'} its price` }, `${wholeGbp(Math.abs(k.diff))} ${k.diff >= 0 ? 'under' : 'over'}`) : h('span', { class: 'muted' }, '–')) : null,
        h('td', null, k ? money(k.maxPay) : h('span', { class: 'muted' }, '–')));
    })));
  renderBuyPsa(v);
}

/**
 * The PSA grades the condition usually gets, as a check on its raw price: their prices, the raw price's share of
 * them, and the workings of an estimate when the raw price is one, or rests on few sales and similar cards give one.
 */
function renderBuyPsa(v) {
  const cond = state.condition;
  const grades = G.CONDITION_GRADES[cond];
  if (!grades) {
    fill($('buy-psa'));
    return;
  }
  const name = COND_LABEL[cond];
  const slabs = v.slabsBy.psa;
  const [high, low] = grades;
  const raw = v.label.value;
  const priced = grades.filter((g) => slabs[g].value);
  const prices = grades.map((g) => (slabs[g].value ? `PSA ${g} ${money(slabs[g].value)}${slabs[g].source === 'own' ? ' (yours)' : ''}` : `no PSA ${g} price`)).join(', ');
  const estimated = v.label.from === 'estimate';
  const estimate = estimated ? v.label.estimate : estimateFor(v.details, cond);
  const share = !estimated && raw && priced.length ? ` The ${name} price is ${priced.map((g) => `${pct(raw / slabs[g].value)} of the PSA ${g}`).join(' and ')}.` : '';
  fill($('buy-psa'),
    h('h3', { class: 'label' }, `As a PSA ${low}–${high}`),
    h('p', { class: 'buy-psa-line' }, `${name} usually grades PSA ${low}–${high}: ${prices}.${share}`),
    estimate ? [
      h('p', { class: 'buy-psa-line' }, estimated
        ? `Pulse has no raw ${C.GRADE_LABELS[pricedAs(cond)]} price, so it's estimated: the PSA price times the share of it similar cards' raw copies sell for.${v.label.asNm ? " Too few similar cards have PSA 10 or 9 prices to estimate Mint from, so it's priced as NM." : ''}`
        : `From similar cards' PSA and raw prices, it would be ${money(estimate.value)}:`),
      estimateTable(v, estimate),
    ] : estimating(v.details, cond) ? h('p', { class: 'buy-psa-line muted' }, 'Checking similar cards…') : null);
}

/** An estimate's workings: each PSA price times its share, the similar cards behind the share, and their mean. */
function estimateTable(v, estimate) {
  const { match, details } = v;
  const kind = details.rarity ? `${details.rarity} cards` : 'cards';
  const where = (p) => (p.scope === 'era' ? `${match.language} ${kind} of the same era` : `${kind} in ${match.set_name}`);
  return h('table', { class: 'tiers estimate' },
    h('tbody', null,
      estimate.parts.map((p) => h('tr', null,
        h('td', null, `PSA ${p.grade} ${money(p.slab)}${p.own ? ' (yours)' : ''} × ${pct(p.share)}`,
          h('span', { class: 'sub' }, `The middle share of ${p.n} ${where(p)}, with PSA ${p.grade}s at ${wholeGbp(p.low)}–${wholeGbp(p.high)}`)),
        h('td', null, money(p.value)))),
      estimate.parts.length > 1 ? h('tr', null, h('td', null, h('b', null, 'Their mean')), h('td', null, h('b', null, money(estimate.value)))) : null));
}

const SLAB_KEYS = Object.keys(C.SLABS);

/**
 * The Market tab: Pulse's price, change and sales count for every condition and slab grade.
 * - Raw conditions share one change and sales count, which Pulse gives for the card as a whole.
 * - Each row links to that grade's sales on Card Ladder; lookups saved before the connector also list their eBay sales.
 */
function renderMarket(v) {
  const { details, match } = v;
  const market = details.market || {};
  const change = (x) => (x === null || x === undefined ? h('span', { class: 'muted' }, '–') : h('span', { class: T.changeDirection(x) }, T.changeLabel(x)));
  const count = (x) => (x === null || x === undefined ? h('span', { class: 'muted' }, '–') : String(x));
  const link = (g) => h('a', { class: 'cl-link', href: C.cardLadderUrl(match, g), target: '_blank', title: `${C.GRADE_LABELS[g]} sales on Card Ladder, in your browser` }, '↗');
  const own = ownNow();
  const price = (g) => {
    const p = priceOf(details, g);
    if (p.value !== null) return money(p.value);
    if (own[g]) return h('span', { class: 'muted', title: 'Your price; Pulse has none' }, `${money(own[g].gbp)} yours`);
    const l = v.labels[g];
    if (l && l.from === 'estimate') return h('span', { class: 'muted', title: 'Estimated from its PSA prices; Pulse has none' }, `${money(l.value)} est.`);
    return h('span', { class: 'muted' }, '–');
  };
  const rawFigures = market.nm || null;
  const group = (label, m) => h('tr', { class: 'group' },
    h('td', { colspan: '2' }, label),
    h('td', null, m ? change(m.change7) : null),
    h('td', null, m ? change(m.change30) : null),
    h('td', null, m ? count(m.sales30) : null),
    h('td'));
  const on = (g) => (g === pricedAs(state.condition) ? 'on' : null);

  const shown = state.showAllSales ? details.sales : details.sales.slice(0, SALES_SHOWN);
  const saved = details.sales.length
    ? h('div', { class: 'panel-block' },
      h('h3', { class: 'panel-title' }, 'eBay sales saved with this lookup'),
      h('p', { class: 'panel-sub' }, 'From before TCG Portal used Pulse\'s connector, which has no individual sales.'),
      h('table', { class: 'sales' }, h('tbody', null, shown.map((s) =>
        h('tr', null,
          h('td', { class: 'when' }, fmtDate(s.date)),
          h('td', { class: 'price-cell' }, h('span', { class: 'flag' }, s.region.toUpperCase()), C.gbp(s.gbp)),
          h('td', { class: 'listing' }, s.url ? h('a', { href: s.url, target: '_blank' }, s.title) : s.title))))),
      details.sales.length > SALES_SHOWN
        ? h('button', { class: 'btn ghost small more', type: 'button', onclick: () => { state.showAllSales = !state.showAllSales; renderMarket(computeView()); } },
          state.showAllSales ? 'Show fewer' : `Show all ${details.sales.length}`)
        : null)
    : null;

  const pop = details.pop;
  fill($('panel-market'),
    h('div', { class: 'panel-block' },
      h('h3', { class: 'panel-title' }, 'Pulse market'),
      h('p', { class: 'panel-sub' }, 'Prices from recent sales, in GBP. ↗ opens that grade\'s sales on Card Ladder, in your browser.'),
      h('table', { class: 'market-table' },
        h('thead', null, h('tr', null, ['Grade', 'Price', '7 days', '30 days', 'Sold 30d', ''].map((t) => h('th', null, t)))),
        h('tbody', null,
          group('Raw card', rawFigures),
          C.CONDITIONS.map((g) => h('tr', { class: on(g) }, h('td', null, h('b', null, C.GRADE_LABELS[g])), h('td', null, price(g)), h('td'), h('td'), h('td'), h('td', null, link(g)))),
          group('Graded', null),
          SLAB_KEYS.filter((g) => !g.startsWith('ace') || g === 'ace10' || priceOf(details, g).value !== null || own[g]).map((g) => {
            const m = market[g] || null;
            return h('tr', null,
              h('td', null, h('b', null, C.GRADE_LABELS[g])),
              h('td', null, price(g)),
              h('td', null, change(m && m.change7)),
              h('td', null, change(m && m.change30)),
              h('td', null, count(m && m.sales30)),
              h('td', null, link(g)));
          }))),
      pop ? h('p', { class: 'pop-line' }, `PSA population ${pop.total.toLocaleString('en-GB')} · ${pct(pop.gemRate)} PSA 10s, as Pulse records it.`) : null),
    saved);
}

/** The Grade page's Numbers: the raw price and every PSA and ACE value the checks use, each with where to check it. */
function renderGrading(v) {
  const srcText = (s, key) => {
    if (s.source === 'own') return `Yours · ${fmtDate(s.day)}`;
    if (s.source === 'eBay') return `eBay ×${s.count}`;
    if (s.source !== 'Pulse') return 'no data';
    const m = v.details.market && v.details.market[key];
    return m && m.sales30 !== null ? `Pulse · ${m.sales30} sold` : 'Pulse';
  };
  const link = (href, text, title) => (href ? h('a', { class: 'cl-link', href, target: '_blank', title }, `${text} ↗`) : null);
  const cardLadder = (grade, text) => link(C.cardLadderUrl(v.match, grade), 'Card Ladder', `${text} sales on Card Ladder, in your browser`);
  const pages = v.details.pages || {};
  // One row per value: its name and source, the number the checks use, and where to check its sales.
  const field = (key, text, src, links) => [
    h('label', { for: `grade-input-${key}` }, text, src ? h('span', { class: 'src' }, src) : null),
    h('input', {
      id: `grade-input-${key}`,
      class: 'input',
      type: 'number',
      min: '0',
      step: '0.01',
      value: v.inputs[key] === null || v.inputs[key] === undefined ? '' : String(Math.round(v.inputs[key] * 100) / 100),
      'data-key': key,
      oninput: onGradeInput,
      onchange: onGradeCommit,
    }),
    h('span', { class: 'src-links' }, links),
  ];
  const slabRows = (company) => G.SCENARIOS.map((g) => {
    const grade = `${company}${g}`;
    const text = C.GRADE_LABELS[grade];
    return field(inputKey(company, g), text, srcText(v.slabsBy[company][g], grade), [
      cardLadder(grade, text),
      link(pages[grade], 'Pulse', `The ${text} on Pulse; its Other marketplaces tab lists sales on Alt, Goldin and Fanatics Collect`),
    ]);
  });
  const rawName = `Raw ${COND_LABEL[state.condition]}`;
  fill($('panel-grading'),
    h('div', { class: 'panel-block' },
      h('h3', { class: 'panel-title' }, 'Your numbers'),
      h('p', { class: 'panel-sub' }, "Where to grade and the ladder use these. The links open sales in your browser: Card Ladder for every grade, Ungraded for raw copies, and each slab's Pulse page, whose Other marketplaces tab lists its Alt, Goldin and Fanatics Collect sales. A price you type in is kept with the card for 30 days and used in place of Pulse's."),
      h('div', { class: 'inputs' },
        field('raw', rawName, { own: 'Yours', ebay: 'eBay', estimate: 'Estimate' }[v.label.from] || 'Pulse', [
          cardLadder(pricedAs(state.condition), rawName),
          link(C.ungradedUrl(v.match), 'Ungraded', 'Sold copies of this card on Ungraded, in every condition, in your browser'),
        ]),
        h('div', { class: 'inputs-group' }, 'PSA'),
        slabRows('psa'),
        h('div', { class: 'inputs-group' }, 'ACE'),
        slabRows('ace')),
      h('button', { id: 'reset-inputs', class: 'btn ghost small reset', type: 'button', hidden: !state.gradeInputs && !ownShown().length, onclick: resetInputs }, "Reset to Pulse's prices")));
}

/** The grades of your prices that Numbers shows: the condition you're on, and PSA and ACE 10 to 5. */
function ownShown() {
  const own = ownNow();
  const slabs = Object.keys(G.COMPANIES).flatMap((co) => G.SCENARIOS.map((g) => `${co}${g}`));
  return [pricedAs(state.condition), ...slabs].filter((g) => own[g]);
}

function onGradeInput(e) {
  const key = e.target.dataset.key;
  const value = e.target.value === '' ? null : Number(e.target.value);
  state.gradeInputs = { ...computeView().inputs, [key]: value };
  const v = computeView();
  renderWhere(v);
  renderLadder(v);
  renderTiers(v);
  $('reset-inputs').hidden = false;
  saveLookup();
}

/** Saves a figure typed in Numbers as your price for that grade (the raw one for the condition you're on). */
function onGradeCommit(e) {
  const key = e.target.dataset.key;
  const grade = key === 'raw' ? pricedAs(state.condition) : key.startsWith('a') ? `ace${key.slice(1)}` : `psa${key}`;
  const name = C.GRADE_LABELS[grade];
  const value = e.target.value === '' ? null : Number(e.target.value);
  if (value === null) changeOwn((cardId) => call(api.ownClear, cardId, grade), `Back to Pulse's ${name} price.`);
  else if (value > 0) changeOwn((cardId) => call(api.ownSet, cardId, grade, value), `Kept your ${name} price of ${money(value)} for 30 days.`);
}

/** Drops your prices for the grades Numbers shows, and any edits being typed. */
function resetInputs() {
  const grades = ownShown();
  state.gradeInputs = null;
  if (!grades.length) {
    render();
    saveLookup();
    return;
  }
  changeOwn(async (cardId) => {
    let points = state.own.points;
    for (const g of grades) points = await call(api.ownClear, cardId, g);
    return points;
  }, "Back to Pulse's prices.");
}

/** The Grade page's Tiers: profit at the condition's grades under every PSA (Black Label) and ACE tier. */
function renderTiers(v) {
  const cond = state.condition;
  const grades = G.CONDITION_GRADES[cond];
  if (!grades) {
    fill($('panel-tiers'), h('div', { class: 'panel-block' }, h('h3', { class: 'panel-title' }, 'Tiers'),
      h('p', { class: 'none-yet' }, `Pick Mint, NM or LP to compare the tiers for the grades it usually gets.`)));
    return;
  }
  const signed = (n) => (n === null ? h('span', { class: 'muted' }, '–') : h('span', { class: n >= 0 ? 'pos' : 'neg' }, signedWhole(n)));
  const raw = v.ladders.psa[cond].raw;
  const table = (company) => {
    const co = G.COMPANIES[company];
    const check = v.ladders[company][cond];
    const rows = G.tierRows({ company, rawGbp: raw, values: v.valuesBy[company], grades, gbpPerUsd: state.fx.rate, aceSelect: state.aceSelect });
    return h('div', { class: 'panel-block' },
      h('h3', { class: 'panel-title' }, co.via ? `${co.name}, through ${co.via}` : co.name),
      h('p', { class: 'panel-sub' }, company === 'psa'
        ? `5% off. Highlighted: the cheapest tier whose cap covers the PSA ${grades[0]} value.`
        : `Highlighted: the cheapest tier you can use. Core and Value are for AceSelect members${state.aceSelect ? '' : '; tick ACE Select member under Where to grade if you are one'}.`),
      h('table', { class: 'tiers' },
        h('thead', null, h('tr', null, h('th', null, 'Tier'), grades.map((g) => h('th', null, `${co.name} ${g}`)))),
        h('tbody', null, rows.map((t) => h('tr', {
          class: t.name === check.tier ? 'best' : !t.fits || !t.available ? 'nofit' : null,
          title: !t.available ? 'For AceSelect members only' : !t.fits ? "The value is over this tier's cap" : null,
        },
        h('td', null, t.name, h('span', { class: 'sub' }, [money(t.fee), `${t.days.replace('-', '–')} days`, t.maxUsd ? `max $${t.maxUsd.toLocaleString('en-US')}` : t.members ? 'members only' : null].filter(Boolean).join(' · '))),
        grades.map((g) => h('td', null, signed(t.profit[g]))))))));
  };
  fill($('panel-tiers'),
    h('p', { class: 'panel-sub tiers-lede' }, `Profit after each tier's fee for ${COND_NAME[cond]}, which usually comes back ${gradeRange(grades)}, against ${money(raw)} raw.`),
    table('psa'),
    table('ace'),
    h('p', { class: 'footnote' }, `Fees exclude postage and insurance. PSA caps converted at $1 = £${state.fx.rate.toFixed(3)}. ACE's prices are from acegrading.com on 30 November 2026; it lists no value caps, but its compensation cover differs by tier. The same grades are assumed for both, though ACE's standards may not match PSA's.`));
}

// ---------- Trends ----------

const SVG_NS = 'http://www.w3.org/2000/svg';
const TREND_DAYS = { '3m': 92, '1y': 366 };

/** Builds an SVG element: like h(), but every attribute is set as an attribute (SVG has no className). */
function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

/** When the card's prices were fetched, in ms: trends are measured back from then, so saved lookups read the same. */
function asOfTime(details) {
  return Date.parse(state.savedAt || details.fetchedAt || '') || Date.now();
}

const isoDay = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * What Trends can chart: the raw card (Pulse's NM price) and each slab grade with a price.
 * - [{ key, label, productId, price, ref, refName, market, sales, own }]; ref is the price to compare against, own your
 *   sold prices ([{ day, gbp }]).
 */
function trendSeries(v) {
  const market = v.details.market || {};
  const mine = state.own.cardId === C.withGrade(v.match.product_id, null, null) ? state.own.points : [];
  const raw = {
    key: 'raw',
    label: 'Raw NM',
    productId: C.withGrade(v.match.product_id, null, null),
    price: priceOf(v.details, 'nm').value,
    ref: labelFor(v.sell, v.details, 'nm').value,
    refName: 'NM label',
    market: market.nm || null,
    sales: v.sell.nm.sales,
    own: mine.filter((p) => p.grade === 'nm'),
  };
  const slabs = Object.entries(C.SLABS).map(([g, [grader, grade]]) => {
    const numbered = G.SCENARIOS.includes(Number(grade));
    return {
      key: g,
      label: C.GRADE_LABELS[g],
      productId: C.withGrade(v.match.product_id, grader, grade),
      price: priceOf(v.details, g).value,
      ref: numbered ? v.inputs[inputKey(grader.toLowerCase(), grade)] : priceOf(v.details, g).value,
      refName: numbered ? 'Your number' : 'Pulse now',
      market: market[g] || null,
      sales: v.details.sales.filter((x) => x.graded && x.grade === g),
      own: mine.filter((p) => p.grade === g),
    };
  });
  return [raw, ...slabs].filter((x) => x.price !== null || x.sales.length || x.own.length);
}

let trendsTimer = null;

/** Fetches a year of Pulse prices for each series not loaded yet, redrawing Trends as they arrive. */
function loadHistories(v, series) {
  const d = v.details;
  d.history = d.history || {};
  const pid = v.match.product_id;
  for (const x of series) {
    if (x.key in d.history) continue;
    d.history[x.key] = null; // loading
    call(api.history, x.productId, '1y')
      .then((points) => { d.history[x.key] = points; })
      .catch(() => { d.history[x.key] = []; })
      .finally(() => {
        if (!hasResult() || current().match.product_id !== pid) return;
        clearTimeout(trendsTimer);
        trendsTimer = setTimeout(() => {
          renderTrends(computeView());
          saveLookup();
        }, 80);
      });
  }
}

function pickSeries(key) {
  state.trendSeries = key;
  renderTrends(computeView());
}

function setPeriod(key) {
  state.trendPeriod = key;
  prefs.set('trendPeriod', key);
  renderTrends(computeView());
}

function renderTrends(v) {
  const panel = $('panel-trends');
  if (panel.hidden) {
    state.trendsStale = true;
    return;
  }
  state.trendsStale = false;
  const series = trendSeries(v);
  if (!series.length) {
    fill(panel, h('h3', { class: 'panel-title' }, 'Trends'), h('p', { class: 'none-yet' }, 'Pulse has no prices for this card to chart yet.'));
    return;
  }
  loadHistories(v, series);
  const width = Math.max(240, panel.clientWidth - 40);
  const days = TREND_DAYS[state.trendPeriod] || TREND_DAYS['1y'];
  const year = days > 100;
  const sel = series.find((x) => x.key === (state.trendSeries || 'raw')) || series[0];
  const hist = v.details.history[sel.key];
  const points = T.cleanPoints(hist || []);
  const shown = T.windowPoints(points, days);
  const sum = T.summarise(points, days);
  const m = sel.market;
  const fact = (k, val, cls) => h('div', { class: 'fact' }, h('span', { class: 'k' }, k), h('span', { class: `v${cls ? ` ${cls}` : ''}` }, val));
  const changeFact = (k, c) => (c === null || c === undefined ? fact(k, '–', 'muted') : fact(k, T.changeLabel(c), T.changeDirection(c)));
  let chart;
  if (hist === null) chart = h('span', { class: 'sk sk-chart' });
  else if (shown.length < 2) chart = h('p', { class: 'none-yet chart-empty' }, 'Pulse has no price history for this grade yet.');
  else chart = historyChart(sel, shown, width);

  fill(panel,
    h('div', { class: 'panel-block' },
      h('div', { class: 'trend-head' },
        h('h3', { class: 'panel-title' }, `${sel.label} price`),
        h('div', { class: 'period', role: 'radiogroup', 'aria-label': 'Period' },
          [['3m', '3M'], ['1y', '1Y']].map(([k, text]) => h('button', {
            type: 'button',
            role: 'radio',
            'aria-checked': String(state.trendPeriod === k),
            class: state.trendPeriod === k ? 'on' : null,
            onclick: () => setPeriod(k),
          }, text)))),
      h('p', { class: 'panel-sub' }, "Pulse's market price, week by week. Hover the line for a week's price."),
      h('div', { class: 'series', role: 'radiogroup', 'aria-label': 'Grade to chart' },
        series.map((x) => h('button', {
          type: 'button',
          role: 'radio',
          'aria-checked': String(x.key === sel.key),
          class: `series-chip${x.key === sel.key ? ' on' : ''}`,
          onclick: () => pickSeries(x.key),
        }, x.label))),
      chart,
      h('div', { class: 'facts' },
        fact('Now', sum.last !== null ? money(sum.last) : sel.price !== null ? money(sel.price) : '–'),
        changeFact('30 days', m && m.change30 !== null ? m.change30 : sum.change30), // Pulse's own figure, as in Market
        changeFact(year ? '1 year' : '90 days', year ? sum.change365 : sum.change90),
        fact(year ? '1-year range' : '3-month range', sum.low === null ? '–' : `${wholeGbp(sum.low)} – ${wholeGbp(sum.high)}`),
        fact('Sold, 7 days', m && m.sales7 !== null ? String(m.sales7) : '–'),
        fact('Sold, 30 days', m && m.sales30 !== null ? String(m.sales30) : '–'))),
    h('div', { class: 'panel-block' },
      h('h3', { class: 'panel-title' }, 'Every grade'),
      h('p', { class: 'panel-sub' }, `How each grade has moved over ${year ? 'the year' : '3 months'}. Click a row to chart it.`),
      gradeTable(v, series, sel.key, days)));
}

/** Pulse's price for one grade over time, with your price as a dashed line and a crosshair that reads off any week. */
function historyChart(series, points, width) {
  const height = 190;
  const m = { l: 46, r: 10, t: 14, b: 22 };
  const t0 = T.toTime(points[0].date);
  const t1 = T.toTime(points[points.length - 1].date);
  const sales = T.datedSales(series.sales).filter((x) => T.toTime(x.date) >= t0);
  const own = series.own.filter((p) => T.toTime(p.day) >= t0);
  const values = points.map((p) => p.value).concat(series.ref ? [series.ref] : [], sales.map((x) => x.gbp), own.map((p) => p.gbp));
  const top = Math.max(...values);
  const y = T.niceScale(Math.min(...values), top, 3, Math.max(top * 0.1, 2)); // at least 10% (or £2) tall
  const X = (t) => m.l + ((t - t0) / (t1 - t0 || 1)) * (width - m.l - m.r);
  const Y = (val) => m.t + (1 - (val - y.min) / (y.max - y.min)) * (height - m.t - m.b);
  const line = points.map((p) => `${X(T.toTime(p.date))},${Y(p.value)}`).join(' ');
  const base = Y(y.min);
  const guide = s('line', { class: 'ch-guide', x1: 0, x2: 0, y1: m.t, y2: height - m.b, visibility: 'hidden' });
  const marker = s('circle', { class: 'ch-marker', cx: 0, cy: 0, r: 4.5, visibility: 'hidden' });
  const tip = h('div', { class: 'chart-tip slim', hidden: true });
  const hideTip = () => {
    tip.hidden = true;
    for (const el of [guide, marker]) el.setAttribute('visibility', 'hidden');
  };
  const hover = s('rect', {
    class: 'ch-hover',
    x: m.l,
    y: m.t,
    width: width - m.l - m.r,
    height: height - m.t - m.b,
    onmousemove: (e) => {
      const box = e.currentTarget.ownerSVGElement.getBoundingClientRect();
      const x = ((e.clientX - box.left) * width) / box.width;
      let best = points[0];
      for (const p of points) if (Math.abs(X(T.toTime(p.date)) - x) < Math.abs(X(T.toTime(best.date)) - x)) best = p;
      const px = X(T.toTime(best.date));
      const py = Y(best.value);
      for (const el of [guide, marker]) el.setAttribute('visibility', 'visible');
      guide.setAttribute('x1', px);
      guide.setAttribute('x2', px);
      marker.setAttribute('cx', px);
      marker.setAttribute('cy', py);
      fill(tip, h('b', null, money(best.value)), ` · ${fmtDate(best.date)}`);
      tip.hidden = false;
      tip.style.left = `${Math.min(Math.max((px * box.width) / width, 60), box.width - 60)}px`;
      tip.style.top = `${(py * box.height) / height - 10}px`;
    },
    onmouseleave: hideTip,
  });
  const svg = s('svg', { class: 'chart', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `${series.label} price over time` },
    y.ticks.map((tv) => [
      s('line', { class: 'ch-grid', x1: m.l, x2: width - m.r, y1: Y(tv), y2: Y(tv) }),
      s('text', { class: 'ch-label', x: m.l - 8, y: Y(tv) + 4, 'text-anchor': 'end' }, wholeGbp(tv)),
    ]),
    [t0, (t0 + t1) / 2, t1].map((tv, i) => s('text', { class: 'ch-label', x: X(tv), y: height - 5, 'text-anchor': ['start', 'middle', 'end'][i] }, fmtDate(isoDay(tv)))),
    s('polygon', { class: 'ch-area', points: `${X(t0)},${base} ${line} ${X(t1)},${base}` }),
    series.ref ? [
      s('line', { class: 'ch-ref', x1: m.l, x2: width - m.r, y1: Y(series.ref), y2: Y(series.ref) }),
      s('text', { class: 'ch-ref-label', x: m.l + 4, y: Y(series.ref) - 6 }, `${series.refName} ${wholeGbp(series.ref)}`),
    ] : null,
    s('polyline', { class: 'ch-line', points: line }),
    sales.map((sale) => s('circle', { class: `ch-dot ${sale.region}`, cx: X(T.toTime(sale.date)), cy: Y(sale.gbp), r: 3.5 })),
    // Pulse's last weekly point can be a few days old, so a price typed in since sits at the right edge.
    own.map((p) => s('rect', { class: 'ch-own', x: Math.min(X(T.toTime(p.day)), width - m.r) - 4, y: Y(p.gbp) - 4, width: 8, height: 8, transform: `rotate(45 ${Math.min(X(T.toTime(p.day)), width - m.r)} ${Y(p.gbp)})` })),
    guide,
    marker,
    hover);
  return h('div', { class: 'chart-wrap' },
    svg,
    tip,
    h('div', { class: 'chart-key' },
      h('span', { class: 'k-line' }, 'Pulse price'),
      series.ref ? h('span', { class: 'k-ref' }, series.refName) : null,
      sales.length ? h('span', { class: 'k-uk' }, 'Saved eBay sale') : null,
      own.length ? h('span', { class: 'k-own' }, 'Your price') : null));
}

/** A small line of a grade's price over the window, coloured by which way it went. */
function sparkline(points) {
  if (points.length < 2) return null;
  const w = 72;
  const ht = 22;
  const t0 = T.toTime(points[0].date);
  const t1 = T.toTime(points[points.length - 1].date);
  const lo = Math.min(...points.map((p) => p.value));
  const hi = Math.max(...points.map((p) => p.value));
  const X = (t) => 1 + ((t - t0) / (t1 - t0 || 1)) * (w - 2);
  const Y = (val) => (hi === lo ? ht / 2 : 2 + (1 - (val - lo) / (hi - lo)) * (ht - 4));
  const dir = T.changeDirection(points[points.length - 1].value / points[0].value - 1);
  return s('svg', { class: `spark ${dir}`, width: w, height: ht, viewBox: `0 0 ${w} ${ht}`, 'aria-hidden': 'true' },
    s('polyline', { points: points.map((p) => `${X(T.toTime(p.date))},${Y(p.value)}`).join(' ') }));
}

/** Every grade's price, 30-day and longer change, and a sparkline; a row per series. */
function gradeTable(v, series, selected, days) {
  const history = v.details.history || {};
  const year = days > 100;
  const change = (c, loading) => (c === null || c === undefined
    ? h('span', { class: 'muted' }, loading ? '…' : '–')
    : h('span', { class: T.changeDirection(c) }, T.changeLabel(c)));
  return h('table', { class: 'grade-trends' },
    h('thead', null, h('tr', null, ['Grade', 'Now', '30 days', year ? '1 year' : '90 days', ''].map((t) => h('th', null, t)))),
    h('tbody', null, series.map((x) => {
      const loading = history[x.key] === null;
      const points = T.cleanPoints(history[x.key] || []);
      const sum = T.summarise(points, days);
      return h('tr', { class: x.key === selected ? 'on' : null, onclick: () => pickSeries(x.key), title: `Chart ${x.label}` },
        h('td', null, h('b', null, x.label)),
        h('td', null, x.price === null ? '–' : wholeGbp(x.price)),
        h('td', null, change(x.market && x.market.change30 !== null ? x.market.change30 : sum.change30, loading)),
        h('td', null, change(year ? sum.change365 : sum.change90, loading)),
        h('td', { class: 'spark-cell' }, sparkline(T.windowPoints(points, days))));
    })));
}

// ---------- Dialogs ----------

/**
 * Shows the shared dialog with a title, body nodes and buttons; resolves when it closes.
 * - actions: [{ label, primary, onclick }]; an onclick returning false keeps the dialog open (e.g. on a bad field).
 */
function openDialog(title, body, actions) {
  const dlg = $('dialog');
  return new Promise((resolve) => {
    const buttons = actions.map((a) => h('button', {
      type: a.primary ? 'submit' : 'button',
      class: `btn${a.primary ? ' primary' : ' ghost'}`,
      onclick: async (e) => {
        e.preventDefault();
        if (a.onclick && (await a.onclick()) === false) return;
        dlg.close();
      },
    }, a.label));
    fill(dlg, h('form', { class: 'dialog-form', method: 'dialog' },
      h('h2', { class: 'dialog-title' }, title),
      body,
      h('div', { class: 'dialog-actions' }, buttons)));
    dlg.addEventListener('close', () => resolve(), { once: true });
    dlg.showModal();
    const first = dlg.querySelector('input, select, textarea');
    if (first) first.focus();
  });
}

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', null, hint) : null);
}

const today = () => new Date().toISOString().slice(0, 10);

// ---------- Whatnot link ----------

async function showLink() {
  let info = await call(api.linkInfo).catch(() => null);
  const code = h('code', { class: 'pair-code' });
  const status = h('p', { class: 'link-status' });
  const paint = () => {
    code.textContent = info ? info.token : '–';
    status.className = `link-status ${info && info.listening ? 'up' : 'down'}`;
    status.textContent = !info ? "Couldn't read the link's state."
      : info.listening ? `Listening on 127.0.0.1:${info.port}, for this Mac only.` : info.error || 'Not listening.';
  };
  paint();
  const copy = h('button', { type: 'button', class: 'btn small', onclick: () => {
    navigator.clipboard.writeText(code.textContent);
    copy.textContent = 'Copied';
    setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
  } }, 'Copy');
  const renew = h('button', { type: 'button', class: 'btn ghost small', onclick: async () => {
    if (!window.confirm('Make a new pairing code? The Whatnot script stops working until you paste the new one into it.')) return;
    info = await call(api.linkNewToken);
    paint();
  } }, 'New code');
  await openDialog('Whatnot link', [
    status,
    h('p', { class: 'dialog-text' }, "The Whatnot Comps script sends the cards it scans here, gets their prices from Pulse through TCG Portal, and logs what you win under Bought. TCG Portal has to be open for that."),
    field('Pairing code', h('div', { class: 'pair-row' }, code, copy, renew), "In the script's panel on a stream, open TCG Portal link and paste this code."),
  ], [{ label: 'Done', primary: true }]);
}

// ---------- Bought ----------

const GRADE_CHOICES = [...UI_CONDITIONS, ...Object.keys(C.SLABS)];
const gradeName = (g) => (g ? COND_LABEL[g] || g.toUpperCase() : '');

/** The Bought it dialog for the card on screen, at the condition you're on. */
async function boughtIt() {
  if (!hasResult()) return;
  const v = computeView();
  const m = v.match;
  const allIn = state.buy.ask > 0 ? Math.round((state.buy.ask + (state.buy.extra > 0 ? state.buy.extra : 0)) * 100) / 100 : null;
  const price = h('input', { class: 'input', type: 'number', min: '0', step: '0.01', placeholder: '0.00', required: true, value: allIn === null ? null : String(allIn) });
  const grade = h('select', { class: 'select' }, GRADE_CHOICES.map((g) => h('option', { value: g, selected: g === state.condition }, gradeName(g))));
  const qty = h('input', { class: 'input', type: 'number', min: '1', step: '1', value: '1' });
  const when = h('input', { class: 'input', type: 'date', value: today() });
  const notes = h('input', { class: 'input', type: 'text', placeholder: 'Seller, show, anything to remember' });
  await openDialog(`Bought ${m.card_name}`, [
    h('p', { class: 'dialog-text' }, C.describeMatch(m)),
    h('div', { class: 'field-row' }, field('Paid (GBP, all in)', price), field('Grade', grade)),
    h('div', { class: 'field-row' }, field('Quantity', qty), field('Bought on', when)),
    field('Notes', notes),
  ], [
    { label: 'Cancel' },
    { label: 'Save', primary: true, onclick: () => savePurchase({
      kind: 'card',
      productId: C.withGrade(m.product_id, null, null),
      name: m.card_name,
      set: m.set_name,
      number: m.card_number,
      language: m.language,
      grade: grade.value,
      quantity: Number(qty.value) || 1,
      priceGbp: Number(price.value),
      boughtOn: when.value || today(),
      notes: notes.value.trim() || null,
      lookupId: state.lookup ? state.lookup.id : null,
    }, price) },
  ]);
}

/** The Add dialog in Bought, for sealed products or anything Comps hasn't looked up. */
async function addByHand() {
  const kind = h('select', { class: 'select' }, h('option', { value: 'sealed' }, 'Sealed product'), h('option', { value: 'card' }, 'Card'));
  const name = h('input', { class: 'input', type: 'text', placeholder: 'e.g. Abyss Eye booster box (JP)', required: true });
  const grade = h('select', { class: 'select', disabled: true }, GRADE_CHOICES.map((g) => h('option', { value: g }, gradeName(g))));
  kind.addEventListener('change', () => { grade.disabled = kind.value === 'sealed'; });
  const price = h('input', { class: 'input', type: 'number', min: '0', step: '0.01', placeholder: '0.00', required: true });
  const qty = h('input', { class: 'input', type: 'number', min: '1', step: '1', value: '1' });
  const when = h('input', { class: 'input', type: 'date', value: today() });
  const notes = h('input', { class: 'input', type: 'text', placeholder: 'Seller, show, anything to remember' });
  await openDialog('Add a purchase', [
    h('div', { class: 'field-row' }, field('Kind', kind), field('Grade', grade)),
    field('Name', name),
    h('div', { class: 'field-row' }, field('Paid (GBP, all in)', price), field('Quantity', qty)),
    h('div', { class: 'field-row' }, field('Bought on', when), field('Notes', notes)),
  ], [
    { label: 'Cancel' },
    { label: 'Save', primary: true, onclick: () => {
      if (!name.value.trim()) {
        name.focus();
        return false;
      }
      return savePurchase({
        kind: kind.value,
        name: name.value.trim(),
        grade: kind.value === 'sealed' ? null : grade.value,
        quantity: Number(qty.value) || 1,
        priceGbp: Number(price.value),
        boughtOn: when.value || today(),
        notes: notes.value.trim() || null,
      }, price);
    } },
  ]);
}

/** Saves a purchase from a dialog; returns false (keeping the dialog open) when the price is missing. */
async function savePurchase(p, priceInput) {
  if (!(priceInput.value !== '' && p.priceGbp >= 0)) {
    priceInput.focus();
    return false;
  }
  try {
    const saved = await call(api.purchasesAdd, p);
    state.purchases.unshift(saved);
    renderBought();
    setStatus(`Bought: ${saved.name}, ${money(saved.priceGbp)}`);
    return true;
  } catch (err) {
    setStatus(err.message, 'error');
    return false;
  }
}

function showList(which) {
  state.list = which === 'bought' ? 'bought' : 'lookups';
  prefs.set('leftList', state.list);
  for (const b of document.querySelectorAll('[data-list]')) b.classList.toggle('on', b.dataset.list === state.list);
  const bought = state.list === 'bought';
  $('history-list').hidden = bought;
  $('bought-list').hidden = !bought;
  $('bought-head').hidden = !bought;
  $('history-filter').placeholder = bought ? 'Filter what you bought' : 'Filter by name or set';
  if (bought) renderBought();
  else renderHistory();
}

function renderBought() {
  $('bought-count').textContent = state.purchases.length ? String(state.purchases.length) : '';
  if (state.list !== 'bought') return;
  const q = $('history-filter').value.trim().toLowerCase();
  const items = state.purchases.filter((p) => !q || `${p.name} ${p.set || ''} ${p.number || ''} ${p.notes || ''}`.toLowerCase().includes(q));
  const valued = state.purchases.filter((p) => p.valueGbp !== null);
  const paid = state.purchases.reduce((sum, p) => sum + p.priceGbp, 0);
  const paidValued = valued.reduce((sum, p) => sum + p.priceGbp, 0);
  const worth = valued.reduce((sum, p) => sum + p.valueGbp, 0);
  const gain = worth - paidValued;
  fill($('bought-sum'),
    h('span', null, `Paid ${wholeGbp(paid)}`),
    valued.length ? h('span', null, `Worth ${wholeGbp(worth)}`) : null,
    valued.length ? h('span', { class: gain >= 0 ? 'up' : 'down' }, signedWhole(gain)) : null);
  const list = $('bought-list');
  if (!items.length) {
    fill(list, h('li', { class: 'history-empty' }, state.purchases.length ? 'No matches.'
      : 'Nothing yet. Use Bought it on a card, Won it in the Whatnot script, or Add for sealed products.'));
    return;
  }
  fill(list, items.map((p) => {
    const change = p.valueGbp === null ? null : p.valueGbp - p.priceGbp;
    return h('li', { title: [p.listing, p.notes, p.valueDay ? `Valued from Pulse on ${p.valueDay}` : null].filter(Boolean).join('\n') || null, onclick: () => openPurchase(p) },
      h('span', { class: 'h-name' }, p.quantity > 1 ? `${p.name} ×${p.quantity}` : p.name),
      h('span', { class: 'h-price' }, money(p.priceGbp)),
      h('span', { class: 'h-meta' }, [p.kind === 'sealed' ? 'Sealed' : gradeName(p.grade), fmtDate(p.boughtOn), p.source === 'whatnot' ? 'Whatnot' : null].filter(Boolean).join(' · ')),
      h('span', { class: `h-gain ${change === null ? 'muted' : change >= 0 ? 'up' : 'down'}` },
        change === null ? 'no value yet' : `now ${wholeGbp(p.valueGbp)} · ${signedWhole(change)}`),
      h('button', { type: 'button', class: 'h-remove', title: 'Remove this purchase', onclick: (e) => { e.stopPropagation(); removePurchase(p); } }, '×'));
  }));
}

async function removePurchase(p) {
  if (!window.confirm(`Remove ${p.name} (${money(p.priceGbp)}) from Bought?`)) return;
  await call(api.purchasesRemove, p.id);
  state.purchases = state.purchases.filter((x) => x.id !== p.id);
  renderBought();
}

/** Opens a purchase's card: its price-list row when it has one, else a fresh lookup. Sealed items have no card view. */
function openPurchase(p) {
  if (p.lookupId && state.history.some((e) => e.id === p.lookupId)) return openSaved({ id: p.lookupId });
  if (!p.productId) return setStatus('TCG Portal has no card page for this item.');
  const match = { product_id: p.productId, card_name: p.name, set_name: p.set, card_number: p.number, language: p.language, image_url: null };
  return runLookup(() => showMatches([match], {}, 'bought'));
}

async function refreshValues() {
  const btn = $('bought-refresh');
  btn.disabled = true;
  setStatus('Fetching today’s Pulse prices for what you bought...', 'busy');
  try {
    state.purchases = await call(api.purchasesRefresh);
    renderBought();
    setStatus('Values updated.');
  } catch (err) {
    setStatus(err.status === 401 ? 'Connect Pulse first (top right).' : err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function exportList() {
  const res = state.list === 'bought' ? await api.purchasesExport() : await api.historyExport();
  if (!res.ok) setStatus(res.error, 'error');
  else if (res.value) setStatus(`Saved to ${res.value}`);
}

// ---------- Start ----------

/** Keys: Space scans, 1-5 set the condition, C copies, N shows the next match, Cmd+K searches, Esc leaves a field. */
function onKey(e) {
  if ($('dialog').open) return; // the dialog has its own keys (Esc closes it)
  const typing = e.target.closest('input, textarea, select');
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    setSource('search');
    $('search-input').select();
    return;
  }
  if (e.key === 'Escape') {
    if (typing) e.target.blur();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space') {
    if (state.source === 'search') return;
    e.preventDefault();
    if (state.source === 'camera') scanCamera();
    else scanWindow();
    return;
  }
  const n = Number(e.key);
  if (Number.isInteger(n) && n >= 1 && n <= UI_CONDITIONS.length) setCondition(UI_CONDITIONS[n - 1]);
  else if (e.key.toLowerCase() === 'c') copyPrice();
  else if (e.key.toLowerCase() === 'b') showPage('buy');
  else if (e.key.toLowerCase() === 'g') showPage('grade');
  else if (e.key.toLowerCase() === 'a' && hasResult()) {
    e.preventDefault(); // the A would otherwise land in the field it focuses
    showPage('buy');
    $('buy-ask').focus();
    $('buy-ask').select();
  }
  else if (e.key.toLowerCase() === 'e') {
    e.preventDefault(); // the E would otherwise land in the price field it opens
    editOwn();
  }
  else if (e.key.toLowerCase() === 'n') nextMatch();
}

function init() {
  buildConditions();
  buildLadder();
  for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => setSource(t.dataset.source));
  for (const t of document.querySelectorAll('.itab')) t.addEventListener('click', () => showTab(t.dataset.tab));
  for (const b of document.querySelectorAll('.pages [data-page]')) b.addEventListener('click', () => showPage(b.dataset.page));
  for (const b of document.querySelectorAll('[data-company]')) {
    b.addEventListener('click', () => {
      state.company = b.dataset.company;
      prefs.set('ladderCompany', state.company);
      if (hasResult()) renderLadder(computeView());
    });
  }
  $('ace-select').addEventListener('change', () => {
    state.aceSelect = $('ace-select').checked;
    prefs.set('aceSelect', state.aceSelect);
    if (hasResult()) render();
  });
  for (const id of ['buy-ask', 'buy-extra', 'buy-margin']) $(id).addEventListener('input', onBuyInput);
  $('buy-form').addEventListener('submit', (e) => e.preventDefault());
  syncBuyForm();
  $('pulse-status').addEventListener('click', signIn);
  for (const b of document.querySelectorAll('[data-theme-choice]')) b.addEventListener('click', () => applyTheme(b.dataset.themeChoice));
  darkQuery.addEventListener('change', () => { if (prefs.get('theme', 'system') === 'system') applyTheme('system'); });
  applyTheme(prefs.get('theme', 'system'));
  $('scan-camera').addEventListener('click', () => scanCamera());
  $('scan-window').addEventListener('click', () => scanWindow());
  $('window-refresh').addEventListener('click', () => loadWindows());
  $('window-select').addEventListener('change', () => {
    const w = windows.find((x) => x.id === $('window-select').value);
    if (w) prefs.set('windowName', w.name);
    showWindowPreview();
  });
  $('camera-select').addEventListener('change', (e) => {
    prefs.set('cameraId', e.target.value);
    stopCamera();
    startCamera();
  });
  $('open-screen-settings').addEventListener('click', () => api.openScreenSettings());
  $('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('search-input').value.trim();
    if (text) searchText(text);
  });
  $('history-filter').addEventListener('input', () => (state.list === 'bought' ? renderBought() : renderHistory()));
  $('export').addEventListener('click', exportList);
  $('link-button').addEventListener('click', showLink);
  for (const b of document.querySelectorAll('[data-list]')) b.addEventListener('click', () => showList(b.dataset.list));
  $('bought-add').addEventListener('click', addByHand);
  $('bought-refresh').addEventListener('click', refreshValues);
  api.onLinkLookup((row) => {
    const i = state.history.findIndex((e) => e.id === row.id);
    if (i >= 0) state.history[i] = row;
    else state.history.unshift(row);
    renderHistory();
    setStatus(`From Whatnot: ${row.card.name}`);
  });
  api.onLinkPurchase((p) => {
    state.purchases.unshift(p);
    renderBought();
    setStatus(`Bought on Whatnot: ${p.name}, ${money(p.priceGbp)}`);
  });
  api.onLinkOpen((lookupId) => openSaved({ id: lookupId }));
  document.addEventListener('keydown', onKey);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (hasResult()) renderTrends(computeView()); }, 150);
  });
  // A clicked button keeps focus, which would turn the next Space into a click instead of a scan.
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button, [role="button"]');
    if (b && e.detail > 0) b.blur();
  });
  api.onHotkeyScan(() => {
    if (state.source === 'window') scanWindow();
    else if (state.source === 'camera') scanCamera();
  });

  showPage(state.page);
  setSource(['camera', 'window', 'search'].includes(state.source) ? state.source : 'camera');
  Promise.all([api.historyList(), api.purchasesList()]).then(([lookups, bought]) => {
    if (lookups.ok) state.history = lookups.value;
    if (bought.ok) state.purchases = bought.value;
    showList(state.list);
    renderHistory();
    renderBought();
  });
  loadFx();
  refreshPulse();
}

init();
