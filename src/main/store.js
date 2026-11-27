// Comps' local database: comps.db (SQLite, built into Electron's Node) in the app's data folder.
// - lookups: the price list, one light row per card you priced; the list reads only these.
// - snapshots: everything shown for a lookup (matches, prices, history, your grading edits), read when you reopen it.
// - price_points: every Pulse price Comps has seen, one per card, grade, day and source, so a record builds up over time;
//   source 'own' holds the sold prices you type in (from Ungraded, say).
// - purchases: what you bought (from the Whatnot script or entered by hand), valued from price_points.
// - PRAGMA user_version is the schema version; migrations run in order on open.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = [
  `CREATE TABLE lookups (
     id TEXT PRIMARY KEY,
     at TEXT NOT NULL,              -- when you looked the card up (ISO 8601)
     how TEXT,                      -- 'camera scan', 'search "..."' and so on
     product_id TEXT,               -- Pulse's id for the raw card
     card_name TEXT, set_name TEXT, card_number TEXT, language TEXT, variant TEXT, edition TEXT,
     condition TEXT NOT NULL,       -- mint, nm, lp, mp or hp
     label_price REAL,              -- GBP
     label_from TEXT,               -- 'pulse', 'ebay' or null
     pulse_price REAL,              -- GBP, Pulse's price for the condition
     psa10 REAL,                    -- GBP
     sales_used INTEGER,            -- eBay sales behind an eBay label price (older lookups)
     last_sold_gbp REAL,
     last_sold_date TEXT,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX lookups_by_time ON lookups (at DESC);
   CREATE TABLE snapshots (
     lookup_id TEXT PRIMARY KEY REFERENCES lookups (id) ON DELETE CASCADE,
     data TEXT NOT NULL             -- JSON
   );
   CREATE TABLE price_points (
     card_id TEXT NOT NULL,         -- Pulse's id for the raw card
     grade TEXT NOT NULL,           -- nm, lp, mp, hp, psa10 ... psa5, ace10
     day TEXT NOT NULL,             -- YYYY-MM-DD
     source TEXT NOT NULL,          -- 'pulse-history' (Pulse's series) or 'pulse-market' (price when you looked)
     gbp REAL NOT NULL,
     seen_at TEXT NOT NULL,
     PRIMARY KEY (card_id, grade, day, source)
   );`,
  `CREATE TABLE purchases (
     id TEXT PRIMARY KEY,
     bought_on TEXT NOT NULL,       -- YYYY-MM-DD
     kind TEXT NOT NULL,            -- 'card' or 'sealed'
     product_id TEXT,               -- Pulse's id for the raw card, when known
     name TEXT NOT NULL, set_name TEXT, card_number TEXT, language TEXT,
     grade TEXT,                    -- mint, nm, lp, mp, hp, psa10 ... ace10; null for sealed
     quantity INTEGER NOT NULL DEFAULT 1,
     price_gbp REAL NOT NULL,       -- what you paid in all, fees and postage included
     source TEXT NOT NULL,          -- 'whatnot' or 'manual'
     listing TEXT,                  -- the stream listing's title
     url TEXT,                      -- the show it came from
     notes TEXT,
     lookup_id TEXT,                -- the price-list row it came from
     created_at TEXT NOT NULL
   );
   CREATE INDEX purchases_by_date ON purchases (bought_on DESC, created_at DESC);`,
];

let db = null;

/** Runs `fn` in a transaction, rolling back if it throws. */
function transaction(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function migrate() {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

/**
 * Opens (or creates) comps.db in `dir`.
 * - On first open, imports the old history.json from the same folder and renames it history.json.imported.
 * - `file` overrides the database path (tests use ':memory:').
 */
function open(dir, file = path.join(dir, 'comps.db')) {
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  migrate();
  const legacy = path.join(dir, 'history.json');
  if (fs.existsSync(legacy) && count() === 0) {
    importEntries(JSON.parse(fs.readFileSync(legacy, 'utf8')));
    fs.renameSync(legacy, `${legacy}.imported`);
  }
}

function close() {
  if (db) db.close();
  db = null;
}

const count = () => db.prepare('SELECT count(*) AS n FROM lookups').get().n;

// ---------- Lookups ----------

/** A lookups row in the entry shape the window uses (no snapshot). */
function toEntry(r) {
  return {
    id: r.id,
    at: r.at,
    how: r.how,
    productId: r.product_id,
    card: { name: r.card_name, set: r.set_name, number: r.card_number, language: r.language, variant: r.variant, edition: r.edition },
    condition: r.condition,
    labelPrice: r.label_price,
    labelFrom: r.label_from,
    salesUsed: r.sales_used,
    lastSold: r.last_sold_gbp === null ? null : { gbp: r.last_sold_gbp, date: r.last_sold_date },
    pulsePrice: r.pulse_price,
    psa10: r.psa10,
  };
}

/** The raw card's Pulse id for an entry: its own field, or the selected match in its snapshot (older entries). */
function productIdOf(entry) {
  if (entry.productId) return entry.productId;
  const s = entry.snapshot;
  const m = s && s.matches && s.matches[s.selected || 0];
  return m ? m.product_id : null;
}

const UPSERT_LOOKUP = `
  INSERT INTO lookups (id, at, how, product_id, card_name, set_name, card_number, language, variant, edition, condition,
    label_price, label_from, pulse_price, psa10, sales_used, last_sold_gbp, last_sold_date, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (id) DO UPDATE SET
    how = excluded.how, product_id = excluded.product_id, card_name = excluded.card_name, set_name = excluded.set_name,
    card_number = excluded.card_number, language = excluded.language, variant = excluded.variant, edition = excluded.edition,
    condition = excluded.condition, label_price = excluded.label_price, label_from = excluded.label_from,
    pulse_price = excluded.pulse_price, psa10 = excluded.psa10, sales_used = excluded.sales_used,
    last_sold_gbp = excluded.last_sold_gbp, last_sold_date = excluded.last_sold_date, updated_at = excluded.updated_at`;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (v === null || v === undefined ? null : String(v));

function writeEntry(entry) {
  const c = entry.card || {};
  db.prepare(UPSERT_LOOKUP).run(
    entry.id, entry.at, str(entry.how), str(productIdOf(entry)),
    str(c.name), str(c.set), str(c.number), str(c.language), str(c.variant), str(c.edition),
    entry.condition, num(entry.labelPrice), str(entry.labelFrom), num(entry.pulsePrice), num(entry.psa10),
    num(entry.salesUsed), num(entry.lastSold && entry.lastSold.gbp), str(entry.lastSold && entry.lastSold.date),
    new Date().toISOString(),
  );
  if (entry.snapshot) {
    db.prepare('INSERT INTO snapshots (lookup_id, data) VALUES (?, ?) ON CONFLICT (lookup_id) DO UPDATE SET data = excluded.data')
      .run(entry.id, JSON.stringify(entry.snapshot));
  }
}

function importEntries(entries) {
  transaction(() => {
    for (const e of entries || []) if (e && e.id && e.at && e.condition) writeEntry(e);
  });
}

/** The price list, newest first, without snapshots. */
function list() {
  return db.prepare('SELECT * FROM lookups ORDER BY at DESC').all().map(toEntry);
}

/** One lookup with its snapshot, or null. */
function get(id) {
  const row = db.prepare('SELECT * FROM lookups WHERE id = ?').get(id);
  if (!row) return null;
  const snap = db.prepare('SELECT data FROM snapshots WHERE lookup_id = ?').get(id);
  return { ...toEntry(row), snapshot: snap ? JSON.parse(snap.data) : null };
}

/** Saves a lookup (adding it, or replacing the one with the same id); returns its light row. */
function upsert(entry) {
  transaction(() => writeEntry(entry));
  return toEntry(db.prepare('SELECT * FROM lookups WHERE id = ?').get(entry.id));
}

function remove(id) {
  db.prepare('DELETE FROM lookups WHERE id = ?').run(id);
  return true;
}

// ---------- Price record ----------

/**
 * Records prices for one card and grade: [{ date, value }] in GBP; zero or missing values are skipped.
 * - A later sighting of the same card, grade, day and source replaces the earlier one.
 */
function recordPrices(cardId, grade, points, source) {
  if (!cardId || !grade) return 0;
  const stmt = db.prepare(`INSERT INTO price_points (card_id, grade, day, source, gbp, seen_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (card_id, grade, day, source) DO UPDATE SET gbp = excluded.gbp, seen_at = excluded.seen_at`);
  const seen = new Date().toISOString();
  let n = 0;
  transaction(() => {
    for (const p of points || []) {
      if (!(p && p.value > 0 && p.date)) continue;
      stmt.run(cardId, grade, String(p.date).slice(0, 10), source, p.value, seen);
      n++;
    }
  });
  return n;
}

/** The recorded prices for a card and grade, oldest first: [{ day, gbp, source }]. */
function prices(cardId, grade) {
  return db.prepare('SELECT day, gbp, source FROM price_points WHERE card_id = ? AND grade = ? ORDER BY day, source')
    .all(cardId, grade)
    .map((r) => ({ day: r.day, gbp: r.gbp, source: r.source }));
}

// ---------- Your own sold prices ----------

/** The sold prices you typed in for a card, oldest first: [{ grade, day, gbp }]. */
function ownPrices(cardId) {
  return db.prepare("SELECT grade, day, gbp FROM price_points WHERE card_id = ? AND source = 'own' ORDER BY day, grade")
    .all(cardId)
    .map((r) => ({ grade: r.grade, day: r.day, gbp: r.gbp }));
}

/** Records a sold price you found for a card and grade on `day` (YYYY-MM-DD), replacing one typed that day. */
function setOwnPrice(cardId, grade, gbp, day) {
  return recordPrices(cardId, grade, [{ date: day, value: gbp }], 'own');
}

/**
 * Stops using your sold price for a card and grade: deletes those typed on or after `since` (YYYY-MM-DD).
 * - Older ones are already out of use, and stay as a record.
 */
function clearOwnPrice(cardId, grade, since) {
  return Number(db.prepare("DELETE FROM price_points WHERE card_id = ? AND grade = ? AND source = 'own' AND day >= ?")
    .run(cardId, grade, since).changes);
}

// ---------- Purchases ----------

/** A purchases row (with its latest recorded value) in the shape the window uses. */
function toPurchase(r) {
  return {
    id: r.id,
    boughtOn: r.bought_on,
    kind: r.kind,
    productId: r.product_id,
    name: r.name,
    set: r.set_name,
    number: r.card_number,
    language: r.language,
    grade: r.grade,
    quantity: r.quantity,
    priceGbp: r.price_gbp,
    source: r.source,
    listing: r.listing,
    url: r.url,
    notes: r.notes,
    lookupId: r.lookup_id,
    valueGbp: r.value_gbp === null || r.value_gbp === undefined ? null : r.value_gbp * r.quantity,
    valueDay: r.value_day || null,
  };
}

// The newest Pulse price seen for a purchase's card and grade; Mint is valued as NM, like its label price.
const PURCHASE_SELECT = `
  SELECT p.*, v.gbp AS value_gbp, v.day AS value_day
  FROM purchases p
  LEFT JOIN price_points v ON v.rowid = (
    SELECT rowid FROM price_points
    WHERE card_id = p.product_id AND grade = CASE p.grade WHEN 'mint' THEN 'nm' ELSE p.grade END AND source = 'pulse-market'
    ORDER BY day DESC LIMIT 1)`;

/**
 * Logs a purchase; returns it with its latest value.
 * - p: { kind, name, priceGbp } are required; productId, grade, boughtOn (default today), quantity (default 1),
 *   source (default 'manual'), set, number, language, listing, url, notes and lookupId are optional.
 */
function addPurchase(p) {
  if (!p || !p.name || !(p.priceGbp >= 0)) throw new Error('A purchase needs a name and a price.');
  const id = p.id || `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  db.prepare(`INSERT INTO purchases (id, bought_on, kind, product_id, name, set_name, card_number, language, grade, quantity,
      price_gbp, source, listing, url, notes, lookup_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, str(p.boughtOn) || new Date().toISOString().slice(0, 10), p.kind === 'sealed' ? 'sealed' : 'card', str(p.productId),
    String(p.name), str(p.set), str(p.number), str(p.language), p.kind === 'sealed' ? null : str(p.grade),
    Math.max(1, Math.round(num(p.quantity) || 1)), p.priceGbp, p.source === 'whatnot' ? 'whatnot' : 'manual',
    str(p.listing), str(p.url), str(p.notes), str(p.lookupId), new Date().toISOString(),
  );
  return toPurchase(db.prepare(`${PURCHASE_SELECT} WHERE p.id = ?`).get(id));
}

/** Every purchase, newest first, each with the latest Pulse value Comps has recorded for it. */
function listPurchases() {
  return db.prepare(`${PURCHASE_SELECT} ORDER BY p.bought_on DESC, p.created_at DESC, p.rowid DESC`).all().map(toPurchase);
}

function removePurchase(id) {
  db.prepare('DELETE FROM purchases WHERE id = ?').run(id);
  return true;
}

// ---------- CSV ----------

const CSV_COLUMNS = [
  ['Date', (e) => e.at.slice(0, 16).replace('T', ' ')],
  ['Card', (e) => e.card.name],
  ['Set', (e) => e.card.set],
  ['Number', (e) => e.card.number],
  ['Language', (e) => e.card.language],
  ['Variant', (e) => e.card.variant],
  ['Edition', (e) => e.card.edition],
  ['Condition', (e) => e.condition.toUpperCase()],
  ['Label price (GBP)', (e) => e.labelPrice],
  ['Price from', (e) => e.labelFrom],
  ['Pulse price (GBP)', (e) => e.pulsePrice],
  ['PSA 10 (GBP)', (e) => e.psa10],
  ['eBay sales used', (e) => e.salesUsed],
  ['Last sold (GBP)', (e) => e.lastSold && e.lastSold.gbp],
  ['Last sold date', (e) => e.lastSold && e.lastSold.date],
];

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The price list as CSV, oldest first so a printed list reads in the order you checked the cards. */
function toCsv() {
  const rows = [CSV_COLUMNS.map(([h]) => h).join(',')];
  for (const e of list().reverse()) rows.push(CSV_COLUMNS.map(([, read]) => csvCell(read(e))).join(','));
  return `${rows.join('\n')}\n`;
}

const PURCHASE_CSV = [
  ['Bought on', (p) => p.boughtOn],
  ['Item', (p) => p.name],
  ['Kind', (p) => p.kind],
  ['Set', (p) => p.set],
  ['Number', (p) => p.number],
  ['Language', (p) => p.language],
  ['Grade', (p) => p.grade && p.grade.toUpperCase()],
  ['Quantity', (p) => p.quantity],
  ['Paid (GBP)', (p) => p.priceGbp],
  ['Value now (GBP)', (p) => p.valueGbp],
  ['Valued on', (p) => p.valueDay],
  ['From', (p) => p.source],
  ['Listing', (p) => p.listing],
  ['Show', (p) => p.url],
  ['Notes', (p) => p.notes],
];

/** Purchases as CSV, oldest first. */
function purchasesCsv() {
  const rows = [PURCHASE_CSV.map(([h]) => h).join(',')];
  for (const p of listPurchases().reverse()) rows.push(PURCHASE_CSV.map(([, read]) => csvCell(read(p))).join(','));
  return `${rows.join('\n')}\n`;
}

module.exports = {
  open, close, list, get, upsert, remove, recordPrices, prices, ownPrices, setOwnPrice, clearOwnPrice, toCsv,
  addPurchase, listPurchases, removePurchase, purchasesCsv,
};
