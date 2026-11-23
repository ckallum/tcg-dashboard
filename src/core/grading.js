// Whether a card is worth sending to Black Label Grading, shared by the main process and the renderer
// (window.Grading). Black Label's tiers and value caps follow PSA's service levels.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Grading = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Black Label Grading core services, as listed on their site (November 2026). maxUsd is the highest
  // declared value the tier accepts; a card worth more must go in a higher tier.
  const TIERS = [
    { name: 'Value', feeGbp: 40, maxUsd: 500, days: '90-100' },
    { name: 'Standard', feeGbp: 59, maxUsd: 1000, days: '70-80' },
    { name: 'Priority', feeGbp: 75, maxUsd: 1500, days: '50-60' },
    { name: 'Express', feeGbp: 192, maxUsd: 2500, days: '20-30' },
    { name: 'Super Express', feeGbp: 395, maxUsd: 5000, days: '10-15' },
  ];
  const DISCOUNT = 0.05;
  const SCENARIOS = [10, 9, 8, 7, 6, 5]; // PSA grades the check prices, best first

  // The PSA grades a raw card in each condition usually comes back as, higher first.
  const CONDITION_GRADES = { mint: [10, 9], nm: [8, 7], lp: [6, 5] };

  const round2 = (n) => Math.round(n * 100) / 100;

  /** A tier's fee after the discount, in GBP. */
  function tierFee(tier, discount = DISCOUNT) {
    return round2(tier.feeGbp * (1 - discount));
  }

  /**
   * The tier a card declared at valueGbp goes in: the cheapest whose cap covers it.
   * - A card worth more than every cap uses the top tier; an unknown value uses the cheapest.
   */
  function tierFor(valueGbp, gbpPerUsd) {
    if (!(valueGbp > 0)) return TIERS[0];
    return TIERS.find((t) => valueGbp <= t.maxUsd * gbpPerUsd) || TIERS[TIERS.length - 1];
  }

  /**
   * Every tier against every grade, for the "compare all tiers" table.
   * - rawGbp: what the raw card sells for.
   * - values: { 10, 9, 8, 7, 6, 5 } PSA slab values in GBP; missing grades are null.
   * - gbpPerUsd: exchange rate for the tiers' dollar caps.
   * - pop: PSA population ({ total, counts }) or null; it sets the odds for the expected result.
   *   Without per-grade counts (Pulse's connector only gives the total and gem rate) there are no odds.
   * - Grades below 5, and grades with no value, are assumed to sell for the raw price: no gain, but the fee is spent.
   * - Returns { tiers, recommended, declaredGbp, breakEven, odds } where each tier is
   *   { name, fee, capGbp, days, fits, profit: { 10 ... 5 }, expected }. recommended is the cheapest tier
   *   that fits the PSA 10 value, or the top tier when none does.
   */
  function gradingCheck({ rawGbp, values, gbpPerUsd, pop, discount = DISCOUNT }) {
    const raw = rawGbp > 0 ? rawGbp : null;
    const gain = (g) => (raw !== null && values[g] > 0 ? values[g] - raw : 0);
    const declaredGbp = values[10] > 0 ? values[10] : Math.max(0, ...SCENARIOS.map((g) => values[g] || 0)) || null;

    let odds = null;
    if (pop && pop.total > 0 && pop.counts) odds = Object.fromEntries(SCENARIOS.map((g) => [g, (pop.counts[g] || 0) / pop.total]));

    const tiers = TIERS.map((tier) => {
      const fee = tierFee(tier, discount);
      const capGbp = round2(tier.maxUsd * gbpPerUsd);
      const profit = Object.fromEntries(SCENARIOS.map((g) => [g, raw !== null && values[g] > 0 ? round2(values[g] - raw - fee) : null]));
      const expected = raw !== null && odds ? round2(SCENARIOS.reduce((sum, g) => sum + odds[g] * gain(g), 0) - fee) : null;
      return { name: tier.name, fee, capGbp, days: tier.days, fits: declaredGbp !== null && declaredGbp <= capGbp, profit, expected };
    });

    const recommended = tiers.find((t) => t.name === tierFor(declaredGbp, gbpPerUsd).name);
    // The lowest grade at which this grade and every better one still profit. Slab prices from thin data can
    // put an 8 above a 9, so "an 8 pays" alone could hide a losing 9.
    let breakEven = null;
    for (const g of SCENARIOS) {
      const p = recommended.profit[g];
      if (p === null || p < 0) break;
      breakEven = g;
    }
    return { tiers, recommended, declaredGbp, breakEven, odds };
  }

  /**
   * Whether grading pays for a card in a given raw condition, using the grades that condition usually gets.
   * - condition: a CONDITION_GRADES key ('mint', 'nm', 'lp'); returns null for any other.
   * - The tier is the one the higher grade's value would be declared in (tierFor).
   * - verdict: 'worth' when both grades profit (or the only one with a value does, being the lower),
   *   'top-only' when just the higher grade profits, 'not' when neither does, 'unknown' when neither has a value.
   * - Returns { condition, grades: [high, low], tier, fee, days, raw, values, profit, verdict }.
   */
  function conditionCheck({ rawGbp, values, gbpPerUsd, condition, discount = DISCOUNT }) {
    const grades = CONDITION_GRADES[condition];
    if (!grades) return null;
    const [high, low] = grades;
    const raw = rawGbp > 0 ? rawGbp : null;
    const tier = tierFor(values[high] > 0 ? values[high] : values[low], gbpPerUsd);
    const fee = tierFee(tier, discount);
    const valueOf = (g) => (values[g] > 0 ? values[g] : null);
    const profit = Object.fromEntries(grades.map((g) => [g, raw !== null && valueOf(g) !== null ? round2(valueOf(g) - raw - fee) : null]));

    let verdict;
    if (profit[high] === null && profit[low] === null) verdict = 'unknown';
    else if (profit[low] !== null && profit[low] >= 0 && (profit[high] === null || profit[high] >= 0)) verdict = 'worth';
    else if (profit[high] !== null && profit[high] >= 0) verdict = 'top-only';
    else verdict = 'not';

    return {
      condition,
      grades,
      tier: tier.name,
      fee,
      days: tier.days,
      raw,
      values: Object.fromEntries(grades.map((g) => [g, valueOf(g)])),
      profit,
      verdict,
    };
  }

  // Readable half-widths for the ladder chart, in GBP.
  const LADDER_STEPS = [20, 25, 30, 40, 50, 60, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 2500, 5000, 10000];

  /**
   * The ladder chart's half-width in GBP: profits from -scale to +scale sit to scale, anything past pins to the edge.
   * - With three or more profits, one more than 2.5x the next biggest is left to pin, so it doesn't flatten the rest.
   * - Never under £20, so a few pounds either way doesn't fill the chart.
   * - profits: numbers or nulls (no price); nulls are ignored.
   */
  function ladderScale(profits) {
    const sizes = profits.filter((p) => typeof p === 'number').map(Math.abs).sort((a, b) => b - a);
    if (!sizes.length) return LADDER_STEPS[0];
    const [top, next] = sizes;
    const span = sizes.length >= 3 && top > next * 2.5 ? next * 1.25 : top * 1.1;
    return LADDER_STEPS.find((n) => n >= span) || Math.ceil(span / 5000) * 5000;
  }

  /**
   * Where a profit sits on the ladder chart.
   * - Returns { x, pinned }: x is a percent from the left, 50 being break-even and 6 to 94 the scale's ends;
   *   pinned is 'left' or 'right' when the profit is past the scale, else null.
   */
  function ladderPoint(profit, scale) {
    const r = profit / scale;
    return { x: 50 + 44 * Math.max(-1, Math.min(1, r)), pinned: r > 1 ? 'right' : r < -1 ? 'left' : null };
  }

  return { TIERS, DISCOUNT, SCENARIOS, CONDITION_GRADES, tierFee, tierFor, gradingCheck, conditionCheck, ladderScale, ladderPoint };
});
