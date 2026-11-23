// Price-history and sales-trend maths, shared by the window and the tests.
// A history is Pulse's price series for one product: [{ date: 'YYYY-MM-DD', value: GBP }].
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Trends = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY = 86400000;
  const FLAT = 0.02; // changes smaller than this read as "flat"

  const toTime = (iso) => Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);

  /** A history sorted by date, keeping only points with a positive value and a real date. */
  function cleanPoints(points) {
    return (points || [])
      .filter((p) => p && p.value > 0 && !Number.isNaN(toTime(p.date)))
      .map((p) => ({ date: String(p.date).slice(0, 10), value: Number(p.value) }))
      .sort((a, b) => toTime(a.date) - toTime(b.date));
  }

  /** The last value on or before a time (ms), or null when the history starts after it. */
  function valueAt(points, t) {
    let found = null;
    for (const p of points) {
      if (toTime(p.date) > t) break;
      found = p.value;
    }
    return found;
  }

  /**
   * Change over the last `days` of a history, as a fraction (0.06 is up 6%).
   * - Measured back from the last point. A history starting up to a week after that date still counts
   *   (Pulse's "1y" series begins the day after a year ago); null when it starts later than that.
   */
  function changeOver(points, days) {
    const clean = cleanPoints(points);
    if (clean.length < 2) return null;
    const last = clean[clean.length - 1];
    const target = toTime(last.date) - days * DAY;
    const before = valueAt(clean, target) ?? (toTime(clean[0].date) - target <= 7 * DAY ? clean[0].value : null);
    return before ? last.value / before - 1 : null;
  }

  /**
   * The points from the last `days` of a history, plus the one just before, so a line starts at the window's edge.
   * - With days of null or Infinity, the whole history.
   */
  function windowPoints(points, days) {
    const clean = cleanPoints(points);
    if (!clean.length || !(days < Infinity)) return clean;
    const from = toTime(clean[clean.length - 1].date) - days * DAY;
    const start = clean.findIndex((p) => toTime(p.date) >= from);
    return start <= 0 ? clean : clean.slice(start - 1);
  }

  /**
   * One history in numbers: { last, lastDate, change30, change90, change365, low, high }.
   * - low and high are over the last `days` (the whole history when omitted); null fields when there's no data.
   */
  function summarise(points, days) {
    const clean = cleanPoints(points);
    const shown = windowPoints(clean, days);
    const values = shown.map((p) => p.value);
    const last = clean[clean.length - 1] || null;
    return {
      last: last ? last.value : null,
      lastDate: last ? last.date : null,
      change30: changeOver(clean, 30),
      change90: changeOver(clean, 90),
      change365: changeOver(clean, 365),
      low: values.length ? Math.min(...values) : null,
      high: values.length ? Math.max(...values) : null,
    };
  }

  /**
   * Sales seen in the `days` up to `asOf` (ms): { raw, graded, total, perWeek }.
   * - sales: normalised sales ({ graded, date }); ones without a date are skipped.
   */
  function recentVolume(sales, asOf, days) {
    const from = asOf - days * DAY;
    const inWindow = (sales || []).filter((s) => {
      const t = toTime(s.date);
      return !Number.isNaN(t) && t > from && t <= asOf;
    });
    const graded = inWindow.filter((s) => s.graded).length;
    return { raw: inWindow.length - graded, graded, total: inWindow.length, perWeek: (inWindow.length / days) * 7 };
  }

  function median(values) {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  /** Sales with a date and a price, oldest first. */
  function datedSales(sales) {
    return (sales || [])
      .filter((s) => s && s.gbp > 0 && !Number.isNaN(toTime(s.date)))
      .sort((a, b) => toTime(a.date) - toTime(b.date));
  }

  /**
   * A running median through a series of sales: [{ date, value }], one point per sale from the third on.
   * - Each value is the median of that sale and up to `n - 1` before it, so one odd sale doesn't swing the line.
   */
  function rollingMedian(sales, n = 5) {
    const dated = datedSales(sales);
    const out = [];
    for (let i = 2; i < dated.length; i++) {
      out.push({ date: String(dated[i].date).slice(0, 10), value: median(dated.slice(Math.max(0, i - n + 1), i + 1).map((s) => s.gbp)) });
    }
    return out;
  }

  /**
   * Recent sales against the ones before: the median of the `days` up to `asOf` (ms) and of the 2 x `days` before that.
   * - Returns { recent: { median, count }, earlier: { median, count }, change }; change is null unless both have 2+ sales.
   */
  function periodMedians(sales, asOf, days = 30) {
    const dated = datedSales(sales);
    const between = (from, to) => dated.filter((s) => toTime(s.date) > from && toTime(s.date) <= to).map((s) => s.gbp);
    const recent = between(asOf - days * DAY, asOf);
    const earlier = between(asOf - 3 * days * DAY, asOf - days * DAY);
    const r = { median: median(recent), count: recent.length };
    const e = { median: median(earlier), count: earlier.length };
    return { recent: r, earlier: e, change: r.count >= 2 && e.count >= 2 ? r.median / e.median - 1 : null };
  }

  /** A short label for a change: "↑ 6%", "↓ 12%", "flat" (under 2% either way), or null. */
  function changeLabel(change) {
    if (typeof change !== 'number' || !Number.isFinite(change)) return null;
    if (Math.abs(change) < FLAT) return 'flat';
    return `${change > 0 ? '↑' : '↓'} ${Math.round(Math.abs(change) * 100)}%`;
  }

  /** 'up', 'down' or 'flat' for a change, matching changeLabel; null without one. */
  function changeDirection(change) {
    if (typeof change !== 'number' || !Number.isFinite(change)) return null;
    return Math.abs(change) < FLAT ? 'flat' : change > 0 ? 'up' : 'down';
  }

  /**
   * A readable axis for values from lo to hi: { min, max, ticks }, with about `count` steps of 1, 2, 2.5 or 5 x 10^n.
   * - A flat range is padded by 10% each way so a line doesn't sit on the frame.
   * - minSpan widens a narrow range around its middle, so near-equal prices don't get penny-sized steps.
   */
  function niceScale(lo, hi, count = 3, minSpan = 0) {
    let a = Math.min(lo, hi);
    let b = Math.max(lo, hi);
    if (b - a < minSpan) {
      const mid = (a + b) / 2;
      a = mid - minSpan / 2;
      b = mid + minSpan / 2;
    }
    if (a === b) {
      const pad = Math.abs(a) * 0.1 || 1;
      a -= pad;
      b += pad;
    }
    const raw = (b - a) / count;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const min = Math.max(0, Math.floor(a / step) * step);
    const max = Math.ceil(b / step) * step;
    const ticks = [];
    for (let t = min; t <= max + step / 1e6; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
    return { min, max, ticks };
  }

  return {
    DAY,
    toTime,
    cleanPoints,
    valueAt,
    changeOver,
    windowPoints,
    summarise,
    recentVolume,
    datedSales,
    rollingMedian,
    periodMedians,
    changeLabel,
    changeDirection,
    niceScale,
  };
});
