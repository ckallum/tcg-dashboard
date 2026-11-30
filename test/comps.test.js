const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core/comps.js');

const DARKRAI = { product_id: 'card:m5_jp|118/081|Holo|null|null|null', card_name: 'Mega Darkrai ex', set_name: 'Abyss Eye', card_number: '118/081', language: 'Japanese' };
const LADY_1ST = { product_id: 'card:xy2_jp|078/080|null|1st Edition|null|null', card_name: 'Pokemon Center Lady', card_number: '078/080', language: 'Japanese' };
const LIGHT_DRAGONITE = { product_id: 'card:neo7_jp|No. 149|Holo|null|null|null', card_name: 'Light Dragonite', card_number: 'No. 149', language: 'Japanese' };
const CHARIZARD_EN = { product_id: 'card:base1|4/102|Holo|null|null|null', card_name: 'Charizard', card_number: '4/102', language: 'English' };

test('reads the condition a seller wrote in the title', () => {
  assert.equal(C.titleCondition('Mega Darkrai ex 118/081 Abyss Eye Japanese NM'), 'nm');
  assert.equal(C.titleCondition('Light Dragonite No. 149 Neo Destiny Japanese Near Mint'), 'nm');
  assert.equal(C.titleCondition('Charizard 4/102 Base Set Holo Lightly Played'), 'lp');
  assert.equal(C.titleCondition('Charizard 4/102 Holo - LP'), 'lp');
  assert.equal(C.titleCondition('Charizard 4/102 Holo MP moderate play'), 'mp');
  assert.equal(C.titleCondition('DMG Light Dragonite NO. 149 Holo Neo Destiny Pokemon Japanese'), 'hp');
  assert.equal(C.titleCondition('Charizard Holo Heavily Played'), 'hp');
});

test('ignores titles that state no condition, two conditions, or are slabs', () => {
  assert.equal(C.titleCondition('Mega Darkrai ex 118/081 Abyss Eye Japanese'), null, '"ex" is a card type, not Excellent');
  assert.equal(C.titleCondition('Mega Darkrai ex HP 280 Japanese'), null, 'HP followed by a number is hit points');
  assert.equal(C.titleCondition('Shining Charizard 107/105 Neo Destiny 1st Edition Holo English 2000 100 HP'), null, 'a number before HP is hit points too');
  assert.equal(C.titleCondition('Charizard 4/102 NM/LP'), null);
  assert.equal(C.titleCondition('2001 POKEMON NEO 4 LIGHT DRAGONITE HOLO PSA 10 Japanese Neo Destiny #149'), null);
  assert.equal(C.titleCondition('2001 Pokemon Japanese Neo 4 Light Dragonite Holo PSA 8 NM-MT'), null);
  assert.equal(C.titleCondition('Light Dragonite CGC GRADE 7 NM'), null);
});

test('checks a title is for this exact card', () => {
  assert.equal(C.titleMatchesCard('Mega Darkrai ex 118/081 Abyss Eye Japanese NM', DARKRAI), true);
  assert.equal(C.titleMatchesCard('Mega Darkrai ex 114/081 Japanese NM', DARKRAI), false, 'different number');
  assert.equal(C.titleMatchesCard('Mega Darkrai ex 118/081 NM', DARKRAI), false, 'Japanese card, no language in title');
  assert.equal(C.titleMatchesCard('Light Dragonite #149 Neo Destiny Japanese NM', LIGHT_DRAGONITE), true);
  assert.equal(C.titleMatchesCard('Pokemon Center Lady 078/080 1st Edition Japanese NM', LADY_1ST), true);
  assert.equal(C.titleMatchesCard('Pokemon Center Lady 078/080 Japanese NM', LADY_1ST), false, '1st Edition card, unlimited listing');
  assert.equal(C.titleMatchesCard('Charizard 4/102 Base Set Holo NM', CHARIZARD_EN), true);
  assert.equal(C.titleMatchesCard('Charizard 4/102 Base Set Holo Japanese NM', CHARIZARD_EN), false, 'English card, Japanese listing');
  assert.equal(C.titleMatchesCard('Charizard 14/102 Holo NM', CHARIZARD_EN), false, '4 inside 14 is not the number');
  // The 151 Dragonite comes as Holo, Poke Ball and Master Ball printings, priced far apart.
  const dragonite = (variant) => ({ product_id: `card:sv2a_jp|149/165|${variant}|null|null|null`, card_number: '149/165', language: 'Japanese' });
  assert.equal(C.titleMatchesCard('Dragonite 149/165 SV2a 151 Japanese Holo NM', dragonite('Holo')), true);
  assert.equal(C.titleMatchesCard('Dragonite 149/165 Master Ball Holo SV2a Japanese NM', dragonite('Holo')), false, 'Master Ball listing for the plain holo');
  assert.equal(C.titleMatchesCard('Dragonite 149/165 Master Ball Holo SV2a Japanese NM', dragonite('Master Ball')), true);
  assert.equal(C.titleMatchesCard('Dragonite 149/165 Poke Ball Holo Japanese NM', dragonite('Master Ball')), false);
  assert.equal(C.titleMatchesCard('Dragonite 149/165 Poké Ball Japanese NM', dragonite('Poké Ball')), true);
  assert.equal(C.titleMatchesCard('Dragonite 149/165 Japanese Holo NM', dragonite('Poké Ball')), false, 'Poke Ball card, plain listing');
  assert.equal(C.titleMatchesCard('Flying Pikachu CoroCoro Japanese NM', { product_id: 'card:unnumbered_jp|Unnumbered-02|null|CoroCoro 1997 (Flying)|null|null', card_number: 'Unnumbered-02', language: 'Japanese' }), true);
});

test('normalises Pulse sales to GBP with ebay.co.uk links', () => {
  const uk = C.normalizeSales({ listings: [{ ebayItemId: '206648627822', title: 'Mega Darkrai EX 118/081', price: 150, currency: 'GBP', condition: 'NM', dateSold: '2026-11-02T00:00:00.000Z' }] }, 'uk');
  assert.deepEqual([uk[0].region, uk[0].grade, uk[0].gbp, uk[0].date, uk[0].graded], ['uk', 'nm', 150, '2026-11-02', false]);
  assert.equal(uk[0].url, 'https://www.ebay.co.uk/sch/i.html?_nkw=%22Mega%20Darkrai%20EX%20118%2F081%22&LH_Sold=1&LH_Complete=1');
  const us = C.normalizeSales({ listings: [
    { ebayItemId: '377604974396', title: 'PSA 10 Japanese Mega Darkrai EX', price: 499.95, currency: 'USD', gradedBy: 'PSA', grade: '10', dateSold: '2026-10-30T00:00:00.000Z', priceGbp: 373.13 },
    { ebayItemId: '1', title: 'no conversion', price: 50, currency: 'USD', condition: 'NM' },
  ] }, 'us');
  assert.deepEqual(us.map((s) => [s.grade, s.gbp, s.graded]), [['psa10', 373.13, true]]);
});

test('merges responses without double-counting a sale', () => {
  const a = [{ id: '1', date: '2026-11-01', gbp: 10 }, { id: '2', date: '2026-11-03', gbp: 12 }];
  const b = [{ id: '2', date: '2026-11-03', gbp: 12 }, { id: '3', date: '2026-10-20', gbp: 9 }];
  assert.deepEqual(C.mergeSales([a, b]).map((s) => s.id), ['2', '1', '3']);
});

test('prices a card from condition-matched sales only', () => {
  const sale = (id, date, gbp, title, region = 'uk', graded = false) => ({ id, date, gbp, title, region, graded, grade: null });
  const sales = C.mergeSales([[
    sale('1', '2026-11-10', 160, 'Mega Darkrai ex 118/081 Abyss Eye Japanese NM'),
    sale('2', '2026-11-08', 150, 'Mega Darkrai ex 118/081 Japanese Near Mint', 'us'),
    sale('3', '2026-11-06', 140, 'Mega Darkrai ex 118/081 Japanese Mint'),
    sale('4', '2026-11-05', 120, 'Mega Darkrai ex 118/081 Japanese LP'),
    sale('5', '2026-11-04', 999, 'Mega Darkrai ex 118/081 Japanese'),
    sale('6', '2026-11-03', 450, 'Mega Darkrai ex 118/081 Japanese PSA 10', 'us', true),
    sale('7', '2026-11-02', 300, 'Mega Darkrai ex 114/081 Japanese NM'),
  ]]);
  const nm = C.sellComps(sales, DARKRAI, 'nm');
  assert.deepEqual(nm.sales.map((s) => s.id), ['1', '2', '3']);
  assert.deepEqual([nm.count, nm.uk, nm.us, nm.median, nm.low, nm.high, nm.suggested, nm.last.id], [3, 2, 1, 150, 140, 160, 150, '1']);
  const lp = C.sellComps(sales, DARKRAI, 'lp');
  assert.deepEqual([lp.count, lp.suggested], [1, 120]);
  const hp = C.sellComps(sales, DARKRAI, 'hp');
  assert.deepEqual([hp.count, hp.median, hp.suggested], [0, null, null]);
});

test('rounds label prices to sensible steps', () => {
  assert.deepEqual([C.roundLabel(3.2), C.roundLabel(7.8), C.roundLabel(12.4), C.roundLabel(152), C.roundLabel(1418)], [3, 8, 12, 150, 1420]);
  assert.equal(C.roundLabel(0.1), 0.5);
  assert.equal(C.roundLabel(null), null);
});

test('values a slab from its eBay sales, else Pulse', () => {
  const sales = [{ grade: 'psa10', gbp: 400 }, { grade: 'psa10', gbp: 500 }, { grade: 'psa9', gbp: 130 }];
  assert.deepEqual(C.slabValue(sales, 'psa10', 335.74), { value: 450, source: 'eBay', count: 2 });
  assert.deepEqual(C.slabValue(sales, 'psa8', '323.72'), { value: 323.72, source: 'Pulse', count: 0 });
  assert.deepEqual(C.slabValue([], 'ace10', null), { value: null, source: null, count: 0 });
});

test('reads Pulse prices, population and search results', () => {
  const prices = C.parseConditionPrices([{ type: 'market_price', value: 150.41, conditionPricing: { lp: { value: 131.79, last_sold_date: '2026-11-10 00:00:00+00' } } }]);
  assert.deepEqual([prices.nm.value, prices.lp.value, prices.lp.lastSold, prices.mp.value], [150.41, 131.79, '2026-11-10', null]);
  const pop = C.parsePsaPop({ graders: { psa: { totalPopulation: 2786, gradeData: { 6: 152, 7: 225, 8: 405, 9: 843, 10: 870 } } } });
  assert.deepEqual(pop.counts, { 10: 870, 9: 843, 8: 405, 7: 225, 6: 152, 5: 0 });
  assert.equal(Math.round(pop.gemRate * 1000), 312);
  assert.equal(C.parsePsaPop(null), null);
  const match = C.searchItemToMatch({ productId: 'card:sv2a_jp|149/165|Holo|null|null|null', name: 'Dragonite', setName: 'Pokemon Card 151', number: '149/165', language: 'Japanese', image: 'https://img.example/x.png' });
  assert.equal(C.describeMatch(match), 'Pokemon Card 151 · 149/165 · Japanese · Holo');
  assert.equal(C.describeMatch(LADY_1ST), '078/080 · Japanese · 1st Edition');
  assert.equal(C.withGrade(DARKRAI.product_id, 'PSA', '10'), 'card:m5_jp|118/081|Holo|null|PSA|10');
});

test('formats pounds', () => {
  assert.equal(C.gbp(1414.3), '£1,414.30');
  assert.equal(C.signedGbp(-3.5), '-£3.50');
  assert.equal(C.signedGbp(12), '+£12.00');
  assert.equal(C.gbp(null), '-');
});

test('builds a Card Ladder search for a card at one grade', () => {
  const dragonite = { card_name: 'Light Dragonite', card_number: 'No. 149' };
  const darkrai = { card_name: 'Mega Darkrai ex', card_number: '118/081' };
  assert.equal(C.cardLadderUrl(dragonite, 'psa7'), 'https://app.cardladder.com/sales-history?q=Light%20Dragonite%20149%20psa%207');
  assert.equal(C.cardLadderUrl(darkrai, 'nm'), 'https://app.cardladder.com/sales-history?q=Mega%20Darkrai%20ex%20118%20nm');
  assert.equal(C.cardLadderUrl({ card_name: 'Pikachu', card_number: null }, 'ace10'), 'https://app.cardladder.com/sales-history?q=Pikachu%20ace%2010');
});

test('builds an Ungraded sold search for a card', () => {
  assert.equal(C.ungradedUrl(LIGHT_DRAGONITE), 'https://www.ungraded.com/search/?sold=1&keyword=Light%20Dragonite%20149');
  assert.equal(C.ungradedUrl(DARKRAI), 'https://www.ungraded.com/search/?sold=1&keyword=Mega%20Darkrai%20ex%20118');
});

test('uses the newest sold price you typed in for each grade, for 30 days', () => {
  const now = Date.parse('2026-11-27T12:00:00Z');
  assert.equal(C.ownSince(now), '2026-10-28');
  const points = [
    { grade: 'nm', day: '2026-11-20', gbp: 118 },
    { grade: 'nm', day: '2026-11-25', gbp: 121.5 },
    { grade: 'lp', day: '2026-10-27', gbp: 90 },
    { grade: 'mp', day: '2026-11-26', gbp: 0 },
  ];
  assert.deepEqual(C.currentOwnPrices(points, now), { nm: { gbp: 121.5, day: '2026-11-25' } }, 'the LP price is too old and the MP one empty');
  assert.deepEqual(C.currentOwnPrices([], now), {});
});

test('checks an asking price against the value, postage and your margin', () => {
  const m = 0.2;
  assert.deepEqual(C.buyCheck({ ask: 95, extra: 5, value: 130, margin: m }), { allIn: 100, diff: 30, kept: 30 / 130, maxPay: 99, verdict: 'buy' });
  assert.equal(C.buyCheck({ ask: 110, extra: 5, value: 130, margin: m }).verdict, 'thin', 'under value, short of 20%');
  const over = C.buyCheck({ ask: 140, value: 130, margin: m });
  assert.equal(over.verdict, 'pass');
  assert.equal(over.diff, -10);
  assert.equal(C.buyCheck({ ask: 104, value: 130, margin: m }).verdict, 'buy', 'exactly 20% is your margin');
  assert.deepEqual(C.buyCheck({ ask: null, extra: 5, value: 130, margin: m }), { allIn: null, diff: null, kept: null, maxPay: 99, verdict: null });
  assert.equal(C.buyCheck({ ask: 10, extra: 5, value: null, margin: m }), null, 'nothing to check against');
  assert.equal(C.buyCheck({ ask: 1, extra: 20, value: 10, margin: m }).maxPay, 0, 'never below nothing');
});
