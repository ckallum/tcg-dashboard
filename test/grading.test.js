const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/core/grading.js');

const FX = 0.75; // GBP per USD

test('applies the 5% discount to every Black Label tier', () => {
  assert.deepEqual(G.TIERS.map((t) => G.tierFee(t)), [38, 56.05, 71.25, 182.4, 375.25]);
});

test('picks the cheapest tier whose cap covers a value, or the top tier', () => {
  assert.equal(G.tierFor(300, FX).name, 'Value'); // $500 cap = £375
  assert.equal(G.tierFor(450, FX).name, 'Standard');
  assert.equal(G.tierFor(4186.62, FX).name, 'Super Express', 'over every cap still gets a tier');
  assert.equal(G.tierFor(null, FX).name, 'Value');
});

test('picks the cheapest tier whose cap covers the PSA 10 value', () => {
  // Mega Darkrai ex: raw NM about £150, PSA 10 £450, over the Value cap of $500 (£375).
  const check = G.gradingCheck({ rawGbp: 150, values: { 10: 450, 9: 130, 8: 120 }, gbpPerUsd: FX, pop: null });
  assert.equal(check.recommended.name, 'Standard');
  assert.equal(check.declaredGbp, 450);
  assert.deepEqual(check.recommended.profit, { 10: 450 - 150 - 56.05, 9: 130 - 150 - 56.05, 8: 120 - 150 - 56.05, 7: null, 6: null, 5: null });
  assert.equal(check.breakEven, 10);
  assert.deepEqual(check.tiers.map((t) => t.fits), [false, true, true, true, true]);
});

test('uses population odds for the expected result, counting lower grades as no gain', () => {
  const pop = { total: 100, counts: { 10: 30, 9: 50, 8: 15 } };
  const check = G.gradingCheck({ rawGbp: 100, values: { 10: 300, 9: 150, 8: 110 }, gbpPerUsd: FX, pop });
  const value = check.tiers[0];
  assert.equal(value.name, 'Value');
  // 0.3*200 + 0.5*50 + 0.15*10 - 38 = 60 + 25 + 1.5 - 38
  assert.equal(value.expected, 48.5);
  assert.deepEqual(check.odds, { 10: 0.3, 9: 0.5, 8: 0.15, 7: 0, 6: 0, 5: 0 });
  assert.equal(check.breakEven, 9);
});

test('a profitable 8 does not count when a 9 loses', () => {
  // Pulse's Mega Darkrai ex slab prices: PSA 8 above PSA 9.
  const check = G.gradingCheck({ rawGbp: 150, values: { 10: 335.74, 9: 132.37, 8: 323.72 }, gbpPerUsd: FX, pop: null });
  assert.equal(check.recommended.name, 'Value');
  assert.ok(check.recommended.profit[8] > 0 && check.recommended.profit[9] < 0);
  assert.equal(check.breakEven, 10);
});

test('counts PSA 7 and 6 in the odds and the break-even grade', () => {
  const pop = { total: 100, counts: { 10: 10, 9: 30, 8: 30, 7: 20, 6: 10 } };
  const check = G.gradingCheck({ rawGbp: 20, values: { 10: 200, 9: 90, 8: 70, 7: 60, 6: 40 }, gbpPerUsd: FX, pop });
  const value = check.tiers[0];
  // 0.1*180 + 0.3*70 + 0.3*50 + 0.2*40 + 0.1*20 - 38 = 18 + 21 + 15 + 8 + 2 - 38
  assert.equal(value.expected, 26);
  assert.deepEqual(value.profit, { 10: 142, 9: 32, 8: 12, 7: 2, 6: -18, 5: null });
  assert.equal(check.breakEven, 7);
});

test('copes with missing values, no raw price and cards over every cap', () => {
  const noRaw = G.gradingCheck({ rawGbp: null, values: { 10: 200, 9: null, 8: null }, gbpPerUsd: FX, pop: null });
  assert.equal(noRaw.recommended.name, 'Value');
  assert.deepEqual(noRaw.recommended.profit, { 10: null, 9: null, 8: null, 7: null, 6: null, 5: null });
  assert.equal(noRaw.breakEven, null);
  const valuable = G.gradingCheck({ rawGbp: 2000, values: { 10: 9000, 9: 3000, 8: 2500 }, gbpPerUsd: FX, pop: null });
  assert.equal(valuable.recommended.name, 'Super Express');
  assert.equal(valuable.recommended.profit[10], 9000 - 2000 - 375.25);
});

test('maps each condition to the grades it usually gets', () => {
  assert.deepEqual(G.CONDITION_GRADES, { mint: [10, 9], nm: [8, 7], lp: [6, 5] });
  assert.equal(G.conditionCheck({ rawGbp: 50, values: {}, gbpPerUsd: FX, condition: 'mp' }), null);
});

test('judges grading by condition, with the Light Dragonite numbers', () => {
  const values = { 10: 1414.3, 9: 287, 8: 168.78, 7: 115.05, 6: 88.97, 5: null };
  // Mint: PSA 10 pays a lot, PSA 9 doesn't cover the Express fee the PSA 10 value needs.
  const mint = G.conditionCheck({ rawGbp: 125, values, gbpPerUsd: FX, condition: 'mint' });
  assert.deepEqual([mint.grades, mint.tier, mint.fee, mint.profit[10], mint.profit[9], mint.verdict], [[10, 9], 'Express', 182.4, 1106.9, -20.4, 'top-only']);
  // NM: PSA 8 just pays at the Value tier, PSA 7 doesn't.
  const nm = G.conditionCheck({ rawGbp: 125, values, gbpPerUsd: FX, condition: 'nm' });
  assert.deepEqual([nm.tier, nm.profit[8], nm.profit[7], nm.verdict], ['Value', 5.78, -47.95, 'top-only']);
  // LP: PSA 6 is worth less than the raw LP card plus the fee; no PSA 5 data.
  const lp = G.conditionCheck({ rawGbp: 92, values, gbpPerUsd: FX, condition: 'lp' });
  assert.deepEqual([lp.profit[6], lp.profit[5], lp.verdict], [-41.03, null, 'not']);
});

test('calls a condition worth grading only when its lower grade pays too', () => {
  const worth = G.conditionCheck({ rawGbp: 20, values: { 8: 90, 7: 70 }, gbpPerUsd: FX, condition: 'nm' });
  assert.deepEqual([worth.profit[8], worth.profit[7], worth.verdict], [32, 12, 'worth']);
  const lowOnly = G.conditionCheck({ rawGbp: 20, values: { 7: 70 }, gbpPerUsd: FX, condition: 'nm' });
  assert.equal(lowOnly.verdict, 'worth', 'only the lower grade has a value, and it pays');
  const unknown = G.conditionCheck({ rawGbp: 20, values: {}, gbpPerUsd: FX, condition: 'nm' });
  assert.equal(unknown.verdict, 'unknown');
  const noRaw = G.conditionCheck({ rawGbp: null, values: { 8: 90, 7: 70 }, gbpPerUsd: FX, condition: 'nm' });
  assert.equal(noRaw.verdict, 'unknown');
});

test('scales the ladder so one big PSA 10 pins instead of flattening the rest', () => {
  // Light Dragonite profits after the fee: Mint 10 and 9, NM 8 and 7, LP 6 (no PSA 5 price).
  const profits = [1106.9, -20.4, 5.78, -41.6, -43.03, null];
  assert.equal(G.ladderScale(profits), 60);
  assert.deepEqual(G.ladderPoint(1106.9, 60), { x: 94, pinned: 'right' });
  assert.equal(G.ladderPoint(0, 60).x, 50, 'break-even sits in the middle');
  assert.ok(Math.abs(G.ladderPoint(-41.6, 60).x - 19.49) < 0.01);
  assert.equal(G.ladderPoint(-41.6, 60).pinned, null);
});

test('keeps a readable ladder scale when there are few or small profits', () => {
  assert.equal(G.ladderScale([]), 20, 'no prices at all');
  assert.equal(G.ladderScale([null, 3, -2]), 20, 'never under £20');
  assert.equal(G.ladderScale([0, 500]), 750, 'two profits never count as an outlier');
  assert.equal(G.ladderScale([120, -90, 100]), 150);
  assert.equal(G.ladderScale([60000]), 70000, 'past the steps, rounds up to £5,000');
});
