const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../src/core/connector.js');

// get_product_details for the Japanese Light Dragonite, raw and PSA 9, as Pulse's connector returned them on 23 Nov 2026.
const RAW = {
  productId: 'card:neo7_jp|No. 149|Holo|null|null|null',
  name: 'Light Dragonite',
  setName: 'Darkness, and to Light...',
  number: 'No. 149',
  grading: null,
  condition: 'nm',
  marketPrice: 129.98,
  priceChange7dPercent: 2.02,
  priceChange30dPercent: 7.82,
  sales7d: 0,
  sales30d: 2,
  url: 'https://pulsetcg.io/cards/light-dragonite-no-149-holo',
  pricesByCondition: { nm: 129.98, lp: 95.61, mp: 64.62, hp: 45.45 },
  gradedPopulation: { totalPopulation: 4104, grade10Probability: 0.182, byGrader: { psa: { total: 4104, grade10Probability: 0.182 } } },
};
const PSA9 = {
  productId: 'card:neo7_jp|No. 149|Holo|null|PSA|9',
  marketPrice: 259.62,
  priceChange7dPercent: -5.96,
  priceChange30dPercent: 1,
  sales7d: 1,
  sales30d: 3,
  url: 'https://pulsetcg.io/cards/light-dragonite-no-149-holo-psa-9',
  pricesByCondition: null,
};
const MATCH = { product_id: RAW.productId, card_name: 'Light Dragonite' };

test('reads a card language from its set id', () => {
  assert.equal(K.languageOf('card:neo7_jp|No. 149|Holo|null|null|null'), 'Japanese');
  assert.equal(K.languageOf('card:sv2a_jp|149/165|Holo|null|null|null'), 'Japanese');
  assert.equal(K.languageOf('card:swsh7|215/203|Holo|null|null|null'), 'English');
});

test('turns a search result into a match and its page slug', () => {
  const { match, slug } = K.productToMatch(RAW);
  assert.deepEqual(match, {
    product_id: RAW.productId,
    card_name: 'Light Dragonite',
    set_name: 'Darkness, and to Light...',
    card_number: 'No. 149',
    language: 'Japanese',
    image_url: null,
  });
  assert.equal(slug, 'light-dragonite-no-149-holo');
});

test('asks for the raw card and every slab grade Comps prices', () => {
  const { raw, slabs } = K.detailIds(MATCH);
  assert.equal(raw, RAW.productId);
  assert.equal(slabs.psa9, PSA9.productId);
  assert.equal(slabs.ace10, 'card:neo7_jp|No. 149|Holo|null|ACE|10');
  assert.equal(slabs.ace8, 'card:neo7_jp|No. 149|Holo|null|ACE|8');
  assert.equal(Object.keys(slabs).length, 12, 'PSA and ACE 10 to 5');
});

test('builds prices, market figures and population from product details', () => {
  const d = K.detailsFrom(MATCH, [PSA9, RAW]);
  assert.equal(d.prices.lp.value, 95.61);
  assert.equal(d.prices.nm.lowData, false, 'two sales in 30 days is enough');
  assert.equal(d.prices.psa9.value, 259.62);
  assert.equal(d.prices.psa10.value, null, 'grades the connector had nothing for');
  assert.equal(d.prices.psa10.lowData, true);
  assert.deepEqual(d.market.psa9, { price: 259.62, change7: -0.0596, change30: 0.01, sales7: 1, sales30: 3 });
  assert.equal(d.market.hp.price, 45.45, 'raw conditions keep their own price');
  assert.equal(d.market.hp.change30, 0.0782, 'and share the raw card change');
  assert.deepEqual(d.pop, { total: 4104, counts: null, gemRate: 0.182 });
  assert.deepEqual(d.sales, []);
  assert.equal(d.slug, 'light-dragonite-no-149-holo');
});

test("keeps each grade's Pulse page, for checking a slab's sales on other marketplaces", () => {
  const recorded = require('./fixtures/light-dragonite-connector.json');
  const d = K.detailsFrom(K.productToMatch(recorded.products[0]).match, recorded.products);
  assert.equal(d.pages.nm, 'https://pulsetcg.io/cards/light-dragonite-no-149-holo');
  assert.equal(d.pages.psa10, 'https://pulsetcg.io/cards/light-dragonite-no-149-holo-psa-10');
  assert.equal(d.pages.psa5, undefined, 'grades the connector had nothing for');
  assert.equal(K.pageUrl('https://pulsetcg.io/cards/a-b?x=1'), 'https://pulsetcg.io/cards/a-b');
  assert.equal(K.pageUrl('https://evil.example/cards/a-b'), null, 'only Pulse pages are linked');
  assert.equal(K.pageUrl(null), null);
});

test("reads a card's set, era and rarity", () => {
  assert.equal(K.setIdOf('card:neo7_jp|No. 149|Holo|null|null|null'), 'neo7_jp');
  assert.equal(K.eraOf('neo7_jp'), 'neo');
  assert.equal(K.eraOf('sv2a_jp'), 'sv');
  assert.equal(K.eraOf('swsh12pt5'), 'swsh');
  assert.equal(K.detailsFrom(MATCH, [{ ...RAW, rarity: 'Rare Holo' }]).rarity, 'Rare Holo');
  assert.equal(K.detailsFrom(MATCH, [RAW, { ...PSA9, rarity: 'Rare Holo' }]).rarity, 'Rare Holo', 'or a slab, when the raw card has none');
  assert.equal(K.detailsFrom(MATCH, []).rarity, null);
});

test('prices the slabs nearest a value raw, leaving the card itself out', () => {
  const row = (id, price, name) => ({ productId: `card:neo7_jp|${id}|Holo|null|PSA|8`, marketPrice: price, name, number: id });
  const rows = [row('No. 149', 175, 'Light Dragonite'), row('No. 059', 165.1, 'Light Arcanine'), row('No. 094', 400.24, 'Dark Gengar'),
    row('No. 157', 61.13, 'Dark Typhlosion'), row('No. 999', null, 'Unpriced')];
  const near = K.nearestSlabs(rows, 175, 'card:neo7_jp|No. 149|Holo|null|null|null', 2);
  assert.deepEqual(near.map((r) => r.name), ['Light Arcanine', 'Dark Gengar']);
  const raw = (id, nm, lp) => ({ productId: `card:neo7_jp|${id}|Holo|null|null|null`, marketPrice: nm, pricesByCondition: { nm, lp } });
  assert.deepEqual(K.slabPairsOf(near, [raw('No. 059', 128.79, 102.05)], 'nm'), [{ raw: 128.79, slab: 165.1, name: 'Light Arcanine', number: 'No. 059' }],
    'a card the connector had no raw price for is left out');
  assert.equal(K.slabPairsOf(near, [raw('No. 059', 128.79, 102.05)], 'lp')[0].raw, 102.05);
});

test('copes with a card the connector does not know', () => {
  const d = K.detailsFrom(MATCH, []);
  assert.equal(d.prices.nm.value, null);
  assert.equal(d.market.nm, null);
  assert.equal(d.pop, null);
  assert.equal(d.slug, null);
});

test("reads a card's picture from its Pulse page's link-preview tags", () => {
  const page = '<head><meta property="og:title" content="Jolteon"><meta property="og:image" content="https://img.pulsetcg.io/cards/images/s8b_jp/Jolteon_193_184.webp"></head>';
  assert.equal(K.ogImageOf(page), 'https://img.pulsetcg.io/cards/images/s8b_jp/Jolteon_193_184.webp');
  assert.equal(K.ogImageOf('<meta property="og:image" content="https://evil.example/x.webp">'), null, "only Pulse's image host");
  assert.equal(K.ogImageOf('<html></html>'), null);
  assert.equal(K.ogImageOf(null), null);
});
