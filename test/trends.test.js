const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/core/trends.js');
const fixture = require('./fixtures/light-dragonite.json');

// Pulse's raw (NM) price history for the Japanese Light Dragonite, a year to 21 Nov 2026, thinned out.
const RAW = [
  { date: '2026-11-21', value: 128.7 },
  { date: '2025-11-22', value: 60.66 },
  { date: '2026-03-28', value: 127.21 },
  { date: '2026-08-22', value: 121.44 },
  { date: '2026-08-29', value: 123.15 },
  { date: '2026-09-05', value: 117.75 },
  { date: '2026-10-17', value: 120.15 },
  { date: '2026-10-24', value: 125.06 },
  { date: '2026-11-14', value: 128.7 },
  { date: '2026-11-20', value: null },
];
const near = (a, b) => Math.abs(a - b) < 1e-4;

test('measures change over 30 days, 90 days and a year', () => {
  assert.ok(near(T.changeOver(RAW, 30), 128.7 / 120.15 - 1), 'from the last price on or before 22 Oct');
  assert.ok(near(T.changeOver(RAW, 90), 128.7 / 121.44 - 1));
  assert.ok(near(T.changeOver(RAW, 365), 128.7 / 60.66 - 1), "Pulse's year starts the day after a year ago");
  assert.equal(T.changeOver(RAW, 800), null, 'no change when the history is too short');
  assert.equal(T.changeOver([{ date: '2026-11-21', value: 5 }], 30), null);
});

test('summarises a history over a window', () => {
  const s = T.summarise(RAW, 90);
  assert.equal(s.last, 128.7);
  assert.equal(s.lastDate, '2026-11-21');
  assert.equal(s.low, 117.75);
  assert.equal(s.high, 128.7);
  assert.equal(T.summarise(RAW).low, 60.66, 'the whole history without a window');
  assert.deepEqual(T.summarise([]), { last: null, lastDate: null, change30: null, change90: null, change365: null, low: null, high: null });
});

test('keeps the point before a window so its line starts at the edge', () => {
  const w = T.windowPoints(RAW, 90);
  assert.equal(w[0].date, '2026-08-22');
  assert.equal(w.length, 7);
  assert.equal(T.windowPoints(RAW, Infinity).length, 9, 'empty values are dropped');
});

test('counts recent raw and graded sales', () => {
  const v = T.recentVolume(fixture.sales, Date.parse('2026-11-16T00:00:00Z'), 15);
  assert.deepEqual({ raw: v.raw, graded: v.graded, total: v.total }, { raw: 8, graded: 5, total: 13 });
  assert.ok(near(v.perWeek, (13 / 15) * 7));
});

const nmSales = fixture.sales.filter((s) => s.grade === 'nm');
const FETCHED = Date.parse(fixture.fetchedAt);

test('draws a running median through sales, from the third sale on', () => {
  const line = T.rollingMedian(nmSales, 5);
  assert.deepEqual(line.map((p) => p.date), ['2026-11-02', '2026-11-08', '2026-11-12', '2026-11-15']);
  assert.deepEqual(line.map((p) => p.value), [129.99, 127.495, 125, 125]);
  assert.deepEqual(T.rollingMedian(nmSales.slice(0, 2)), [], 'no line from two sales');
});

test('compares recent sales with the ones before', () => {
  const p = T.periodMedians(nmSales, FETCHED, 30);
  assert.deepEqual(p.recent, { median: 125, count: 5 });
  assert.deepEqual(p.earlier, { median: 129.99, count: 1 });
  assert.equal(p.change, null, 'one earlier sale is too few to compare');
  const day = (d, gbp) => ({ date: d, gbp });
  const q = T.periodMedians([day('2026-09-01', 100), day('2026-09-20', 110), day('2026-11-01', 120), day('2026-11-10', 132)], FETCHED, 30);
  assert.ok(near(q.change, 126 / 105 - 1));
});

test('labels a change for the screen', () => {
  assert.equal(T.changeLabel(0.0712), '↑ 7%');
  assert.equal(T.changeLabel(-0.125), '↓ 13%');
  assert.equal(T.changeLabel(0.01), 'flat');
  assert.equal(T.changeLabel(null), null);
  assert.equal(T.changeDirection(-0.3), 'down');
});

test('picks readable axis ticks', () => {
  assert.deepEqual(T.niceScale(60.66, 129.26), { min: 50, max: 150, ticks: [50, 75, 100, 125, 150] });
  assert.deepEqual(T.niceScale(100, 100), { min: 90, max: 110, ticks: [90, 100, 110] });
  assert.equal(T.niceScale(5, 900).min, 0, 'never below zero');
  // Two PSA 9 sales 60p apart: whole-pound steps, not pennies.
  assert.deepEqual(T.niceScale(286.7, 287.3, 3, 28.73), { min: 270, max: 310, ticks: [270, 280, 290, 300, 310] });
});
