const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/main/store.js');
const K = require('../src/core/connector.js');

const RAW_ID = 'card:neo7_jp|No. 149|Holo|null|null|null';
const entry = (id, at, extra = {}) => ({
  id,
  at,
  how: 'search "Light Dragonite"',
  productId: RAW_ID,
  card: { name: 'Light Dragonite', set: 'Darkness, and to Light...', number: 'No. 149', language: 'Japanese', variant: 'Holo', edition: null },
  condition: 'nm',
  labelPrice: 130,
  labelFrom: 'pulse',
  salesUsed: 0,
  lastSold: null,
  pulsePrice: 129.98,
  psa10: 1500.26,
  snapshot: { matches: [{ product_id: RAW_ID }], selected: 0, details: { big: 'x'.repeat(1000) } },
  ...extra,
});

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'comps-store-'));

test('saves lookups, lists them newest first without snapshots, and reopens one in full', () => {
  store.open(tempDir(), ':memory:');
  store.upsert(entry('a', '2026-11-20T10:00:00Z'));
  const row = store.upsert(entry('b', '2026-11-21T10:00:00Z'));
  assert.equal(row.snapshot, undefined, 'upsert returns the light row');
  assert.deepEqual(store.list().map((e) => e.id), ['b', 'a']);
  assert.equal(store.list()[0].snapshot, undefined);
  assert.equal(store.get('a').snapshot.details.big.length, 1000);
  assert.equal(store.get('missing'), null);
  store.close();
});

test('replaces a lookup with the same id, so condition edits update its row', () => {
  store.open(tempDir(), ':memory:');
  store.upsert(entry('a', '2026-11-20T10:00:00Z'));
  store.upsert(entry('a', '2026-11-20T10:00:00Z', { condition: 'lp', labelPrice: 96 }));
  const [only, ...rest] = store.list();
  assert.equal(rest.length, 0);
  assert.equal(only.condition, 'lp');
  assert.equal(only.labelPrice, 96);
  store.remove('a');
  assert.equal(store.list().length, 0);
  assert.equal(store.get('a'), null, 'its snapshot goes too');
  store.close();
});

test('imports the old history.json once and keeps it as a backup', () => {
  const dir = tempDir();
  const old = [entry('b', '2026-11-21T10:00:00Z'), { ...entry('a', '2026-11-20T10:00:00Z'), productId: undefined }];
  fs.writeFileSync(path.join(dir, 'history.json'), JSON.stringify(old));
  store.open(dir);
  assert.deepEqual(store.list().map((e) => e.id), ['b', 'a']);
  assert.equal(store.list()[1].productId, RAW_ID, 'older entries get the product id from their snapshot');
  assert.ok(fs.existsSync(path.join(dir, 'history.json.imported')));
  assert.ok(!fs.existsSync(path.join(dir, 'history.json')));
  store.close();
  store.open(dir);
  assert.equal(store.list().length, 2, 'reopening keeps the data');
  store.close();
});

test('records prices once per card, grade, day and source', () => {
  store.open(tempDir(), ':memory:');
  const n = store.recordPrices(RAW_ID, 'nm', [{ date: '2026-11-14', value: 128.7 }, { date: '2026-11-21', value: 128.7 }, { date: '2026-11-07', value: 0 }], 'pulse-history');
  assert.equal(n, 2, 'zero values are skipped');
  store.recordPrices(RAW_ID, 'nm', [{ date: '2026-11-21T09:00:00Z', value: 129.98 }], 'pulse-history');
  store.recordPrices(RAW_ID, 'nm', [{ date: '2026-11-21', value: 129.98 }], 'pulse-market');
  assert.deepEqual(store.prices(RAW_ID, 'nm'), [
    { day: '2026-11-14', gbp: 128.7, source: 'pulse-history' },
    { day: '2026-11-21', gbp: 129.98, source: 'pulse-history' },
    { day: '2026-11-21', gbp: 129.98, source: 'pulse-market' },
  ]);
  store.close();
});

test('keeps the sold prices you type in, and clears the ones in use', () => {
  store.open(tempDir(), ':memory:');
  store.setOwnPrice(RAW_ID, 'nm', 110, '2026-09-01');
  store.setOwnPrice(RAW_ID, 'nm', 118, '2026-11-26');
  store.setOwnPrice(RAW_ID, 'nm', 121.5, '2026-11-26');
  store.setOwnPrice(RAW_ID, 'lp', 90, '2026-11-26');
  store.recordPrices(RAW_ID, 'nm', [{ date: '2026-11-26', value: 129.98 }], 'pulse-market');
  assert.deepEqual(store.ownPrices(RAW_ID), [
    { grade: 'nm', day: '2026-09-01', gbp: 110 },
    { grade: 'lp', day: '2026-11-26', gbp: 90 },
    { grade: 'nm', day: '2026-11-26', gbp: 121.5 },
  ], 'one a day, the later replacing the earlier, and none of Pulse\'s');
  assert.equal(store.clearOwnPrice(RAW_ID, 'nm', '2026-10-28'), 1);
  assert.deepEqual(store.ownPrices(RAW_ID).map((p) => `${p.grade} ${p.day}`), ['nm 2026-09-01', 'lp 2026-11-26'], 'older prices stay as a record');
  assert.equal(store.prices(RAW_ID, 'nm').length, 2, "Pulse's price is untouched");
  store.close();
});

test('exports the price list as CSV, oldest first', () => {
  store.open(tempDir(), ':memory:');
  store.upsert(entry('b', '2026-11-21T10:00:00Z', { card: { name: 'Mega Darkrai ex, "gold"', set: 'Abyss Eye', number: '118/081' } }));
  store.upsert(entry('a', '2026-11-20T10:00:00Z'));
  const lines = store.toCsv().trim().split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith('2026-11-20 10:00,Light Dragonite'));
  assert.ok(lines[2].includes('"Mega Darkrai ex, ""gold"""'), 'quotes cells with commas and quotes');
  store.close();
});

test('logs purchases and values them from the newest recorded Pulse price', () => {
  store.open(tempDir(), ':memory:');
  store.recordPrices(RAW_ID, 'nm', [{ date: '2026-11-20', value: 125 }, { date: '2026-11-23', value: 129.98 }], 'pulse-market');
  store.recordPrices(RAW_ID, 'nm', [{ date: '2026-11-24', value: 999 }], 'pulse-history');
  const won = store.addPurchase({
    kind: 'card', productId: RAW_ID, name: 'Light Dragonite', grade: 'mint', priceGbp: 98.4, boughtOn: '2026-11-23',
    source: 'whatnot', listing: 'Light Dragonite No.149 Neo Destiny NM', url: 'https://www.whatnot.com/live/abc', quantity: 2,
  });
  assert.equal(won.valueGbp, 129.98 * 2, 'Mint is valued as NM, from the market price only, times the quantity');
  assert.equal(won.valueDay, '2026-11-23');
  const sealed = store.addPurchase({ kind: 'sealed', name: 'Abyss Eye booster box', grade: 'nm', priceGbp: 85 });
  assert.equal(sealed.grade, null, 'sealed products have no grade');
  assert.equal(sealed.valueGbp, null, 'and no value until Comps has priced them');
  assert.equal(sealed.source, 'manual');
  assert.deepEqual(store.listPurchases().map((p) => p.name), ['Abyss Eye booster box', 'Light Dragonite']);
  assert.throws(() => store.addPurchase({ kind: 'card', name: 'No price' }), /price/);
  const csv = store.purchasesCsv().trim().split('\n');
  assert.equal(csv.length, 3);
  assert.ok(csv[1].startsWith('2026-11-23,Light Dragonite,card'));
  store.removePurchase(won.id);
  assert.equal(store.listPurchases().length, 1);
  store.close();
});

test('names the grade of a Pulse product id', () => {
  assert.equal(K.gradeKeyOf(RAW_ID), 'nm');
  assert.equal(K.gradeKeyOf('card:neo7_jp|No. 149|Holo|null|PSA|10'), 'psa10');
  assert.equal(K.gradeKeyOf('card:neo7_jp|No. 149|Holo|null|ACE|10'), 'ace10');
  assert.equal(K.gradeKeyOf('card:neo7_jp|No. 149|Holo|null|BGS|9.5'), null);
});
