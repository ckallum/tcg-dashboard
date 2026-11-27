const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/core/link-data.js');
const K = require('../src/core/connector.js');
const recorded = require('./fixtures/light-dragonite-connector.json');

const { match } = K.productToMatch(recorded.products[0]);
const details = { ...K.detailsFrom(match, recorded.products), fetchedAt: recorded.fetchedAt };
const SHOW = 'https://www.whatnot.com/live/00d70e8d-963c-4b25-8078-2632137996de?referringSource=feed';

test('keeps one price-list row per card per show', () => {
  const a = L.lookupIdFor(match.product_id, SHOW);
  assert.equal(a, L.lookupIdFor(match.product_id, 'https://www.whatnot.com/live/00d70e8d-963c-4b25-8078-2632137996de'), 'the query string is ignored');
  assert.notEqual(a, L.lookupIdFor(match.product_id, 'https://www.whatnot.com/live/another-show'));
  assert.match(a, /^wn-[0-9a-f]{16}$/);
});

test('builds a price-list entry for a card seen on a stream', () => {
  const e = L.lookupEntry(details, { grade: 'lp', listing: { title: 'Light Dragonite No.149 LP', url: SHOW } }, new Date('2026-11-23T10:00:00Z'));
  assert.equal(e.condition, 'lp');
  assert.equal(e.labelPrice, 96, "Pulse's LP price, rounded for a label");
  assert.equal(e.pulsePrice, 95.61);
  assert.equal(e.psa10, 1500.26);
  assert.equal(e.how, 'Whatnot: Light Dragonite No.149 LP');
  assert.equal(e.card.language, 'Japanese');
  assert.equal(e.snapshot.details[match.product_id].prices.nm.value, 129.98);
  assert.equal(L.lookupEntry(details, { grade: 'graded' }).condition, 'nm', 'slabs and unknown grades price as NM');
});

test('labels a card from your own sold price when you typed one in', () => {
  const own = { nm: { gbp: 118.4, day: '2026-11-26' } };
  const nm = L.lookupEntry(details, { grade: 'nm', own });
  assert.equal(nm.labelPrice, 120, 'rounded for a label, as Pulse prices are');
  assert.equal(nm.labelFrom, 'own');
  assert.equal(nm.pulsePrice, 129.98, "Pulse's price is kept beside it");
  const lp = L.lookupEntry(details, { grade: 'lp', own });
  assert.equal(lp.labelFrom, 'pulse', 'a price for another condition is not used');
});

test('gives the script prices, 30-day changes and population', () => {
  const v = L.scriptView(details);
  assert.deepEqual(Object.keys(v.prices), L.SCRIPT_GRADES);
  assert.deepEqual(v.prices.psa9, { value: 259.62, lowData: false, change30: 0.01, sales30: 3 });
  assert.equal(v.prices.lp.change30, 0.0782, 'raw conditions share the card change');
  assert.deepEqual(v.pop, { total: 4104, psa10: 748, gemRate: 0.18226120857699804 });
  assert.equal(v.slug, 'light-dragonite-no-149-holo');
});

test('values purchases from the raw card or the slab', () => {
  const raw = match.product_id;
  const ids = L.valueIds([
    { kind: 'card', productId: raw, grade: 'mint' },
    { kind: 'card', productId: raw, grade: 'lp' },
    { kind: 'card', productId: raw, grade: 'psa9' },
    { kind: 'sealed', productId: null, grade: null },
  ]);
  assert.deepEqual(ids, [raw, 'card:neo7_jp|No. 149|Holo|null|PSA|9']);
  const prices = L.pricesFromProducts(recorded.products.slice(0, 3));
  assert.deepEqual(prices.map((p) => `${p.grade} ${p.value}`), ['nm 129.98', 'lp 95.61', 'mp 64.62', 'hp 45.45', 'psa10 1500.26', 'psa9 259.62']);
});
