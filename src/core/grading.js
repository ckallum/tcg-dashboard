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
  const SCENARIOS = [10, 9, 8, 7, 6, 5]; // grades the checks price, best first

  // ACE Grading's service levels (acegrading.com/pricing, 30 November 2026), sent to ACE in the UK directly.
  // - GBP per card; days are business days. Core and Value are for AceSelect members only.
  // - ACE lists no value caps (its compensation cover differs by tier), so the cheapest tier you can use always fits.
  const ACE_TIERS = [
    { name: 'Core', feeGbp: 12, days: '75', members: true },
    { name: 'Value', feeGbp: 14, days: '60', members: true },
    { name: 'Basic', feeGbp: 18, days: '30' },
    { name: 'Standard', feeGbp: 22, days: '15' },
    { name: 'Premier', feeGbp: 28, days: '10' },
    { name: 'Ultra', feeGbp: 50, days: '5' },
    { name: 'Luxury', feeGbp: 100, days: '2' },
  ];

  // Where a card can be graded: PSA through Black Label (TIERS, with the discount), or ACE.
  const COMPANIES = {
    psa: { key: 'psa', name: 'PSA', via: 'Black Label', tiers: TIERS, discount: DISCOUNT },
    ace: { key: 'ace', name: 'ACE', via: null, tiers: ACE_TIERS, discount: 0 },
  };

  // The PSA grades a raw card in each condition usually comes back as, higher first.
  const CONDITION_GRADES = { mint: [10, 9], nm: [8, 7], lp: [6, 5] };

  const round2 = (n) => Math.round(n * 100) / 100;

  const SHARE_NEAREST = 7; // similar cards a raw-to-slab share is the median of
  const SHARE_MIN = 3; // fewest similar cards an estimate rests on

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
   * The tier a card goes in with a company: for PSA the cheapest whose cap covers valueGbp (tierFor); for ACE the
   * cheapest you can use (its member-only tiers only with aceSelect).
   */
  function companyTier(company, valueGbp, gbpPerUsd, aceSelect = false) {
    if (company === 'ace') return ACE_TIERS.find((t) => aceSelect || !t.members);
    return tierFor(valueGbp, gbpPerUsd);
  }

  /**
   * Whether grading pays for a card in a given raw condition, using the grades that condition usually gets.
   * - condition: a CONDITION_GRADES key ('mint', 'nm', 'lp'); returns null for any other.
   * - company: 'psa' (through Black Label, the default) or 'ace'; values are that company's slab values.
   *   The same grades are assumed for both: ACE's standards may not match PSA's.
   * - The tier is companyTier's, for PSA the one the higher grade's value would be declared in.
   * - verdict: 'worth' when both grades profit (or the only one with a value does, being the lower),
   *   'top-only' when just the higher grade profits, 'not' when neither does, 'unknown' when neither has a value.
   * - Returns { condition, company, grades: [high, low], tier, fee, days, raw, values, profit, verdict }.
   */
  function conditionCheck({ rawGbp, values, gbpPerUsd, condition, company = 'psa', aceSelect = false }) {
    const grades = CONDITION_GRADES[condition];
    if (!grades) return null;
    const [high, low] = grades;
    const raw = rawGbp > 0 ? rawGbp : null;
    const tier = companyTier(company, values[high] > 0 ? values[high] : values[low], gbpPerUsd, aceSelect);
    const fee = tierFee(tier, COMPANIES[company].discount);
    const valueOf = (g) => (values[g] > 0 ? values[g] : null);
    const profit = Object.fromEntries(grades.map((g) => [g, raw !== null && valueOf(g) !== null ? round2(valueOf(g) - raw - fee) : null]));

    let verdict;
    if (profit[high] === null && profit[low] === null) verdict = 'unknown';
    else if (profit[low] !== null && profit[low] >= 0 && (profit[high] === null || profit[high] >= 0)) verdict = 'worth';
    else if (profit[high] !== null && profit[high] >= 0) verdict = 'top-only';
    else verdict = 'not';

    return {
      condition,
      company,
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

  /**
   * Where to grade one condition: PSA through Black Label or ACE (conditionChecks at the same raw price, by company).
   * - verdict: 'worth' when a company profits at every grade it has a value for, else 'top-only' when one profits at
   *   the higher grade, else 'not'; 'unknown' when no company has a value.
   * - best: the company behind the verdict, null for 'not' and 'unknown'. Among those that are worth it, the one with
   *   the higher mean profit; among top-only ones, the one making more at the higher grade.
   * - by: how much more best makes a grade on average than the other, over the grades both have values for; null
   *   without such grades, or when best makes less on average (it profits at every grade, the other doesn't).
   * - both: the grades both companies have values for.
   */
  function compareCompanies(checks) {
    const companies = Object.keys(checks);
    const grades = checks[companies[0]].grades;
    const [high] = grades;
    const profit = (c, g) => checks[c].profit[g];
    const priced = (c) => grades.filter((g) => profit(c, g) !== null);
    const both = grades.filter((g) => companies.every((c) => profit(c, g) !== null));
    const mean = (c, gs) => gs.reduce((t, g) => t + profit(c, g), 0) / gs.length;
    const top = (qualifies, score) => companies.filter((c) => priced(c).length && qualifies(c)).sort((a, b) => score(b) - score(a))[0] || null;

    if (!companies.some((c) => priced(c).length)) return { verdict: 'unknown', best: null, by: null, both };
    let verdict = 'worth';
    let best = top((c) => priced(c).every((g) => profit(c, g) >= 0), (c) => mean(c, both.length ? both : priced(c)));
    if (!best) {
      verdict = 'top-only';
      best = top((c) => profit(c, high) !== null && profit(c, high) >= 0, (c) => profit(c, high));
    }
    if (!best) return { verdict: 'not', best: null, by: null, both };
    const other = companies.find((c) => c !== best);
    const by = both.length ? round2(mean(best, both) - mean(other, both)) : null;
    return { verdict, best, by: by !== null && by > 0 ? by : null, both };
  }

  /**
   * Profit at a condition's grades under each of a company's tiers, for the tiers tables.
   * - Returns [{ name, fee, days, members, available, capGbp, fits, profit: { [grade]: GBP or null } }]: capGbp is
   *   PSA's cap in GBP (null for ACE), fits whether the higher grade's value is under it, available false for ACE's
   *   member tiers without aceSelect.
   */
  function tierRows({ company, rawGbp, values, grades, gbpPerUsd, aceSelect = false }) {
    const co = COMPANIES[company];
    const raw = rawGbp > 0 ? rawGbp : null;
    const declared = grades.map((g) => values[g]).find((v) => v > 0) || null;
    return co.tiers.map((t) => {
      const fee = tierFee(t, co.discount);
      const capGbp = t.maxUsd ? round2(t.maxUsd * gbpPerUsd) : null;
      return {
        name: t.name,
        fee,
        days: t.days,
        members: Boolean(t.members),
        available: !t.members || aceSelect,
        maxUsd: t.maxUsd || null,
        capGbp,
        fits: capGbp === null || declared === null || declared <= capGbp,
        profit: Object.fromEntries(grades.map((g) => [g, raw !== null && values[g] > 0 ? round2(values[g] - raw - fee) : null])),
      };
    });
  }

  // ---------- Raw prices from slab prices ----------

  /**
   * What share of a PSA slab's price a raw copy sells for, judged by similar cards.
   * - pairs: [{ raw, slab }] in GBP, one per other card with both prices.
   * - value: this card's slab price. The SHARE_NEAREST pairs whose slab price is nearest it, as a multiple, are used:
   *   cheap slabs are mostly grading cost, so their share runs far lower than an expensive card's.
   * - Returns { share, n, low, high }: those cards' median raw/slab, how many, and their slab price range;
   *   null with under SHARE_MIN usable pairs.
   */
  function rawShare(pairs, value) {
    const usable = (pairs || []).filter((p) => p && p.raw > 0 && p.slab > 0);
    if (!(value > 0) || usable.length < SHARE_MIN) return null;
    const near = usable
      .map((p) => ({ ...p, distance: Math.abs(Math.log(p.slab / value)) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, SHARE_NEAREST);
    const shares = near.map((p) => p.raw / p.slab).sort((a, b) => a - b);
    const mid = Math.floor(shares.length / 2);
    const share = shares.length % 2 ? shares[mid] : (shares[mid - 1] + shares[mid]) / 2;
    const slabs = near.map((p) => p.slab);
    return { share, n: near.length, low: Math.min(...slabs), high: Math.max(...slabs) };
  }

  /**
   * A raw price for a condition, estimated from this card's slab values, for a card with no raw price.
   * - condition: a CONDITION_GRADES key; the estimate uses that condition's PSA grades (NM from PSA 7 and 8).
   * - values: { 10 ... 5 } this card's slab values in GBP, null when missing.
   * - pairs: { [grade]: [{ raw, slab }] } similar cards' prices at each grade (see rawShare).
   * - Each grade with a value and enough pairs gives value x share; the estimate is their mean.
   * - Returns { value, parts: [{ grade, slab, share, n, low, high, value }] }, or null when no grade gives one.
   */
  function estimateRaw({ condition, values, pairs }) {
    const grades = CONDITION_GRADES[condition];
    if (!grades) return null;
    const parts = [];
    for (const g of grades) {
      const slab = values[g] > 0 ? values[g] : null;
      const s = slab ? rawShare(pairs && pairs[g], slab) : null;
      if (s) parts.push({ grade: g, slab, ...s, value: round2(slab * s.share) });
    }
    if (!parts.length) return null;
    return { value: round2(parts.reduce((t, p) => t + p.value, 0) / parts.length), parts };
  }

  return {
    TIERS, ACE_TIERS, COMPANIES, DISCOUNT, SCENARIOS, CONDITION_GRADES, SHARE_MIN,
    tierFee, tierFor, companyTier, gradingCheck, conditionCheck, compareCompanies, tierRows, ladderScale, ladderPoint, rawShare, estimateRaw,
  };
});
