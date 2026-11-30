// Card data shared by the main process (Node require) and the renderer (<script>, as window.Comps).
// Pure functions only: no network, DOM or Electron.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Comps = Object.assign(root.Comps || {}, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CONDITIONS = ['nm', 'lp', 'mp', 'hp'];
  // Slab grades priced alongside the raw card, as [grader, grade] in Pulse's product-id spelling.
  const SLABS = {
    psa10: ['PSA', '10'], psa9: ['PSA', '9'], psa8: ['PSA', '8'], psa7: ['PSA', '7'], psa6: ['PSA', '6'], psa5: ['PSA', '5'],
    ace10: ['ACE', '10'], ace9: ['ACE', '9'], ace8: ['ACE', '8'], ace7: ['ACE', '7'], ace6: ['ACE', '6'], ace5: ['ACE', '5'],
  };
  const GRADES = [...CONDITIONS, ...Object.keys(SLABS)];
  const GRADE_LABELS = {
    nm: 'NM', lp: 'LP', mp: 'MP', hp: 'HP',
    ...Object.fromEntries(Object.entries(SLABS).map(([key, [grader, grade]]) => [key, `${grader} ${grade}`])),
  };
  const CONDITION_NAMES = { nm: 'Near Mint', lp: 'Lightly Played', mp: 'Moderately Played', hp: 'Heavily Played' };
  const SUGGEST_FROM = 5; // newest condition-matched sales the label price is the median of
  const round2 = (n) => Math.round(n * 100) / 100;
  const OWN_DAYS = 30; // a sold price you typed in is used for this many days, then Pulse's price takes over again

  // ---------- Pulse products ----------

  /** A positive price from a number or numeric string; null for null, blanks and zero (Pulse's "no data"). */
  function toPrice(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /**
   * A product id with its grading fields (5th and 6th) replaced.
   * - Pulse ids read "card:set|number|variant|edition|grader|grade".
   * - withGrade(id, null, null) gives the raw card, withGrade(id, 'PSA', '10') its PSA 10 slab.
   */
  function withGrade(productId, grader, grade) {
    const parts = String(productId || '').split('|');
    if (parts.length < 6) return productId;
    parts[4] = grader || 'null';
    parts[5] = grade || 'null';
    return parts.join('|');
  }

  function idField(productId, index) {
    const value = String(productId || '').split('|')[index];
    return value && value !== 'null' ? value : null;
  }

  const variantOf = (productId) => idField(productId, 2);
  const editionOf = (productId) => idField(productId, 3);

  /** "Set . number . language . variant . edition", skipping missing parts. */
  function describeMatch(match) {
    return [match.set_name, match.card_number, match.language, variantOf(match.product_id), editionOf(match.product_id)]
      .filter(Boolean)
      .join(' · ');
  }

  /** A Pulse search result in the scanner's match shape. */
  function searchItemToMatch(item) {
    return {
      product_id: item.productId,
      card_name: item.name,
      set_name: item.setName,
      card_number: item.number,
      language: item.language,
      image_url: item.image || item.thumbnail || null,
    };
  }

  /** Pulse search text ("name number") that ranks a match's own product first. */
  function searchQueryFor(match) {
    return `${match.card_name || ''} ${match.card_number || ''}`.trim();
  }

  /** NM/LP/MP/HP market prices from one product's market-data entries; NM falls back to the plain market price. */
  function parseConditionPrices(entries) {
    const market = (entries || []).find((e) => e && e.type === 'market_price') || {};
    const pricing = market.conditionPricing || {};
    const out = {};
    for (const c of CONDITIONS) {
      const p = pricing[c];
      out[c] = {
        value: toPrice(p && p.value),
        lowData: Boolean(p && p.low_availability),
        lastSold: p && p.last_sold_date ? String(p.last_sold_date).slice(0, 10) : null,
      };
    }
    if (out.nm.value === null) out.nm.value = toPrice(market.value);
    return out;
  }

  /** A graded product's market price: { value, lowData, lastSold }. */
  function parseGradedPrice(entries) {
    const market = (entries || []).find((e) => e && e.type === 'market_price') || {};
    return {
      value: toPrice(market.value),
      lowData: Boolean(market.low_availability),
      lastSold: market.last_sold_date ? String(market.last_sold_date).slice(0, 10) : null,
    };
  }

  /**
   * PSA population from one /api/grade-population entry.
   * - Returns { total, counts: { 10, 9, 8, 7, 6, 5 }, gemRate } or null when Pulse has no PSA data.
   */
  function parsePsaPop(entry) {
    const psa = entry && entry.graders && entry.graders.psa;
    const total = psa ? Number(psa.totalPopulation) : NaN;
    if (!(total > 0)) return null;
    const data = psa.gradeData || {};
    const counts = Object.fromEntries([10, 9, 8, 7, 6, 5].map((g) => [g, Number(data[String(g)]) || 0]));
    return { total, counts, gemRate: counts[10] / total };
  }

  // ---------- eBay sales ----------

  /**
   * A link that finds one sale on ebay.co.uk.
   * - Searches sold listings for the exact title in quotes, which lands on that sale.
   * - The item page isn't used: eBay redirects many ended items to a catalogue page of live listings.
   */
  function soldSearchUrl(title, itemId) {
    const site = 'https://www.ebay.co.uk';
    const phrase = String(title || '').replace(/"/g, '').trim();
    if (phrase) return `${site}/sch/i.html?_nkw=${encodeURIComponent(`"${phrase}"`)}&LH_Sold=1&LH_Complete=1`;
    return /^\d+$/.test(String(itemId || '')) ? `${site}/itm/${itemId}` : null;
  }

  /**
   * A Card Ladder sales-history search for a card at one grade, to check its sales by hand (needs a Card Ladder login).
   * - grade: a GRADES key; slabs search as "psa 7", raw conditions by their short name ("nm").
   * - Uses the name and the number before any slash: slab titles say "#118" where raw ones say "118/081".
   * - Card Ladder's search is loose (other languages and printings show up), so it's for reading, not parsing.
   */
  function cardLadderUrl(match, grade) {
    const slab = /^([a-z]+)(\d+)$/.exec(grade || '');
    const q = [match.card_name, shortNumber(match), slab ? `${slab[1]} ${slab[2]}` : grade].filter(Boolean).join(' ');
    return `https://app.cardladder.com/sales-history?q=${encodeURIComponent(q)}`;
  }

  /**
   * Sold listings on Ungraded (ungraded.com), a UK marketplace for raw cards, searched by the card's name and number.
   * - Every condition shows: Ungraded's keyword search can't narrow to one.
   * - For reading in a browser only: Ungraded's terms and robots.txt forbid automated access.
   */
  function ungradedUrl(match) {
    const q = [match.card_name, shortNumber(match)].filter(Boolean).join(' ');
    return `https://www.ungraded.com/search/?sold=1&keyword=${encodeURIComponent(q)}`;
  }

  /** A card number as sale titles write it: "No. 149" is "149", "118/081" is "118". */
  function shortNumber(match) {
    return String(match.card_number || '').replace(/^no\.?\s*/i, '').split('/')[0].trim();
  }

  // ---------- Buying ----------

  /**
   * Whether an asking price is worth paying against what the card sells for.
   * - ask: the asking price; extra: postage and fees on top (optional); value: what the card sells for; all GBP.
   * - margin: the share of value you want to keep when you sell it on (0.2 is 20%).
   * - Returns { allIn, diff, kept, maxPay, verdict }, or null without a value. diff is value minus all-in (negative when
   *   it costs more), kept is diff as a share of value, and maxPay the most to bid for your margin, postage and fees
   *   allowed for. verdict is 'buy' (your margin or better), 'thin' (under value, short of your margin) or 'pass'
   *   (over value); allIn, diff, kept and verdict are null without an asking price.
   */
  function buyCheck({ ask, extra, value, margin }) {
    if (!(value > 0)) return null;
    const costs = extra > 0 ? extra : 0;
    const maxPay = Math.max(0, round2(value * (1 - margin) - costs));
    if (!(ask > 0)) return { allIn: null, diff: null, kept: null, maxPay, verdict: null };
    const allIn = round2(ask + costs);
    const kept = (value - allIn) / value;
    return { allIn, diff: round2(value - allIn), kept, maxPay, verdict: kept >= margin - 1e-9 ? 'buy' : kept >= 0 ? 'thin' : 'pass' };
  }

  // ---------- Your own sold prices ----------

  /** The first day (YYYY-MM-DD) a sold price you typed in is still used on, for a time in ms. */
  function ownSince(now = Date.now()) {
    return new Date(now - OWN_DAYS * 86400000).toISOString().slice(0, 10);
  }

  /**
   * The sold prices you typed in that are still in use: { [grade]: { gbp, day } }, the latest per grade.
   * - points: [{ grade, day, gbp }] in any order; days before ownSince(now) are ignored.
   */
  function currentOwnPrices(points, now = Date.now()) {
    const since = ownSince(now);
    const out = {};
    for (const p of points || []) {
      if (!(p && p.gbp > 0 && p.day >= since)) continue;
      if (!out[p.grade] || p.day > out[p.grade].day) out[p.grade] = { gbp: p.gbp, day: p.day };
    }
    return out;
  }

  /**
   * Sales from one Pulse /api/ebay-listings response, in GBP.
   * - Each sale: { id, region, grade, gbp, date: 'YYYY-MM-DD'|null, type, title, url }.
   * - grade is Pulse's reading (a raw condition, a SLABS key, or null); sellComps applies the stricter title rules.
   * - UK sales are already in GBP; US sales use Pulse's own priceGbp conversion. Sales with no GBP price are dropped.
   */
  function normalizeSales(body, region) {
    const sales = [];
    for (const l of (body && body.listings) || []) {
      const gbp = toPrice(l.currency === 'GBP' ? l.price : l.priceGbp);
      if (gbp === null) continue;
      let grade = null;
      if (l.gradedBy) {
        const slab = `${String(l.gradedBy).toLowerCase()}${String(l.grade)}`;
        grade = SLABS[slab] ? slab : null;
      } else if (CONDITIONS.includes(String(l.condition || '').toLowerCase())) {
        grade = String(l.condition).toLowerCase();
      }
      sales.push({
        id: String(l.ebayItemId || ''),
        region,
        graded: Boolean(l.gradedBy),
        grade,
        gbp,
        date: l.dateSold ? String(l.dateSold).slice(0, 10) : null,
        type: l.auctionType || '',
        title: l.title || '',
        url: soldSearchUrl(l.title, l.ebayItemId),
      });
    }
    return sales;
  }

  /** Sales from several responses, deduplicated by eBay item id (first copy wins), newest first. */
  function mergeSales(lists) {
    const seen = new Set();
    const out = [];
    for (const list of lists) {
      for (const s of list || []) {
        const key = s.id || `${s.title}|${s.date}|${s.gbp}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(s);
      }
    }
    return out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }

  const GRADED_TITLE = /\b(PSA|BGS|CGC|ACE|SGC|TAG|BECKETT|GMA|AGS)\s*-?\s*(graded?\s*)?(\d|pristine|gem|black label)/i;

  // Words a seller uses to state a raw card's condition. EX is left out (it is also a card type, as in "Darkrai ex"),
  // and HP only counts with no number either side ("HP 280" and "100 HP" are the card's hit points).
  const CONDITION_PATTERNS = {
    nm: /\b(nm|near[\s-]*mint|mint)\b/i,
    lp: /\b(lp|lightly[\s-]*played|light(?:ly)?[\s-]*play(?:ed)?|excellent)\b/i,
    mp: /\b(mp|moderately[\s-]*played|moderate[\s-]*play(?:ed)?)\b/i,
    hp: /\b((?<!\d\s?)hp(?![\s:]*\d)|heavily[\s-]*played|heavy[\s-]*play(?:ed)?|damaged|dmg|poor)\b/i,
  };

  // Printings that share a card's name and number but sell at different prices. A title must name its card's
  // special printing, and must not name one its card isn't.
  const SPECIAL_PRINTINGS = [
    { variant: /master\s*ball/i, title: /master[\s-]*ball/i },
    { variant: /pok[eé]\s*ball/i, title: /pok[eé][\s-]*ball/i },
    { variant: /reverse/i, title: /\breverse\b|\brev[\s-]*holo\b/i },
    { variant: /cosmos/i, title: /\bcosmos\b/i },
  ];

  /**
   * The raw condition a listing title states, or null.
   * - Graded titles return null. So do titles naming two conditions ("NM/LP"), since the sale can't be placed.
   */
  function titleCondition(title) {
    const t = String(title || '');
    if (GRADED_TITLE.test(t)) return null;
    const found = CONDITIONS.filter((c) => CONDITION_PATTERNS[c].test(t));
    return found.length === 1 ? found[0] : null;
  }

  const LANGUAGE_WORDS = {
    Japanese: /\b(japanese|japan|jp|jpn)\b/i,
    Korean: /\b(korean|korea|kr|kor)\b/i,
    Chinese: /\b(chinese|china|cn|s-chinese|t-chinese)\b/i,
  };

  /**
   * Whether a listing title is for this card, not just a card Pulse filed under it.
   * - A plain card number ("118/081", "No. 149") must appear on its own, leading zeros optional. Promo labels
   *   such as "Unnumbered-02" are skipped, since sellers rarely write them.
   * - 1st Edition products need "1st"/"first edition" in the title; other products must not have it.
   * - Special printings (Master Ball, Poke Ball, Reverse Holo, Cosmos) must be named exactly when the card is one.
   * - Non-English cards need their language in the title; English cards must not name another language.
   */
  function titleMatchesCard(title, match) {
    const t = String(title || '');
    const number = String(match.card_number || '').trim();
    const digits = /^(no\.?\s*)?\d+(\/\S+)?$/i.test(number) ? number.match(/\d+/) : null;
    if (digits) {
      const n = String(Number(digits[0]));
      if (!new RegExp(`(^|[^\\d])0*${n}(?!\\d)`).test(t)) return false;
    }
    const firstEd = /\b(1st|first)[\s-]*ed(ition)?\b/i.test(t) || /\b1st\b/i.test(t);
    if (/1st edition/i.test(editionOf(match.product_id) || '') !== firstEd) return false;
    const variant = variantOf(match.product_id) || '';
    for (const p of SPECIAL_PRINTINGS) if (p.variant.test(variant) !== p.title.test(t)) return false;
    const language = match.language || 'English';
    if (LANGUAGE_WORDS[language]) return LANGUAGE_WORDS[language].test(t);
    return !Object.values(LANGUAGE_WORDS).some((re) => re.test(t));
  }

  function median(values) {
    const v = [...values].sort((a, b) => a - b);
    if (!v.length) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  }

  /** A price rounded the way it would go on a label: 50p steps under £10, then £1, £5 and £10 steps. */
  function roundLabel(n) {
    if (!(n > 0)) return null;
    const step = n < 10 ? 0.5 : n < 100 ? 1 : n < 500 ? 5 : 10;
    return Math.max(step, Math.round(n / step) * step);
  }

  /**
   * Raw sales of this card whose titles state the wanted condition, and a label price from them.
   * - Returns { condition, sales (newest first), count, uk, us, median, low, high, last, suggested, basis }.
   * - suggested is the median of the newest SUGGEST_FROM matching sales, rounded with roundLabel.
   */
  function sellComps(sales, match, condition) {
    const matching = (sales || []).filter((s) => !s.graded && titleCondition(s.title) === condition && titleMatchesCard(s.title, match));
    const recent = matching.slice(0, SUGGEST_FROM);
    const prices = recent.map((s) => s.gbp);
    const mid = median(prices);
    return {
      condition,
      sales: matching,
      count: matching.length,
      uk: matching.filter((s) => s.region === 'uk').length,
      us: matching.filter((s) => s.region === 'us').length,
      median: mid,
      low: prices.length ? Math.min(...prices) : null,
      high: prices.length ? Math.max(...prices) : null,
      last: matching[0] || null,
      suggested: roundLabel(mid),
      basis: recent.length,
    };
  }

  /**
   * One slab grade's value in GBP for the grading check.
   * - The median of its newest eBay sales (up to SUGGEST_FROM) when there are any, else Pulse's market price.
   * - Returns { value, source: 'eBay'|'Pulse'|null, count }.
   */
  function slabValue(sales, grade, pulsePrice) {
    const recent = (sales || []).filter((s) => s.grade === grade).slice(0, SUGGEST_FROM);
    if (recent.length) return { value: median(recent.map((s) => s.gbp)), source: 'eBay', count: recent.length };
    const p = toPrice(pulsePrice);
    return { value: p, source: p ? 'Pulse' : null, count: 0 };
  }

  /** Pounds with pence ("£1,234.50"), or "-" when there is no value. */
  function gbp(n) {
    if (!(typeof n === 'number' && Number.isFinite(n))) return '-';
    return `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  /** Signed pounds for a profit or loss ("+£12.00", "-£3.50"). */
  function signedGbp(n) {
    if (!(typeof n === 'number' && Number.isFinite(n))) return '-';
    return `${n < 0 ? '-' : '+'}${gbp(Math.abs(n))}`;
  }

  return {
    CONDITIONS,
    SLABS,
    GRADES,
    GRADE_LABELS,
    CONDITION_NAMES,
    OWN_DAYS,
    toPrice,
    withGrade,
    variantOf,
    editionOf,
    describeMatch,
    searchItemToMatch,
    searchQueryFor,
    parseConditionPrices,
    parseGradedPrice,
    parsePsaPop,
    soldSearchUrl,
    cardLadderUrl,
    ungradedUrl,
    ownSince,
    currentOwnPrices,
    normalizeSales,
    mergeSales,
    titleCondition,
    titleMatchesCard,
    median,
    roundLabel,
    sellComps,
    slabValue,
    buyCheck,
    gbp,
    signedGbp,
  };
});
