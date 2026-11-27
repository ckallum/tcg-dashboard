// Turns answers from Pulse's official connector ("Pulse for AI") into the card data Comps uses.
// The connector gives prices, changes, sales counts and population per product, but no individual eBay listings.
const C = require('./comps.js');

const LANGUAGES = { jp: 'Japanese', kr: 'Korean', cn: 'Chinese', tc: 'Chinese', sc: 'Chinese', th: 'Thai', id: 'Indonesian' };
const THIN = 2; // under this many sales in 30 days, a price is flagged as resting on little data

/** A card's language from its Pulse product id: the set id's suffix ("neo7_jp" is Japanese), English without one. */
function languageOf(productId) {
  const set = String(productId || '').replace(/^card:/, '').split('|')[0];
  const suffix = set.includes('_') ? set.split('_').pop().toLowerCase() : '';
  return LANGUAGES[suffix] || 'English';
}

/** The slug of a Pulse card page address ("https://pulsetcg.io/cards/<slug>"), or null. */
function slugFromUrl(url) {
  const m = /\/cards\/([^/?#]+)/.exec(String(url || ''));
  return m ? decodeURIComponent(m[1]) : null;
}

/** A product's page on Pulse, rebuilt from its slug so only pulsetcg.io card pages are linked; null without one. */
function pageUrl(url) {
  const slug = slugFromUrl(url);
  return slug && /^https:\/\/(www\.)?pulsetcg\.io\//.test(String(url)) ? `https://pulsetcg.io/cards/${encodeURIComponent(slug)}` : null;
}

/** A search_products result as { match, slug }, the match in the scanner's shape. */
function productToMatch(p) {
  return {
    match: {
      product_id: p.productId,
      card_name: p.name,
      set_name: p.setName,
      card_number: p.number,
      language: languageOf(p.productId),
      image_url: p.image || null,
    },
    slug: slugFromUrl(p.url),
  };
}

/**
 * Which grade a Pulse product id is: 'nm' for the raw card (Pulse's raw price is near mint), a SLABS key such as
 * 'psa10' for a slab Comps prices, or null for other slabs.
 */
function gradeKeyOf(productId) {
  const parts = String(productId || '').split('|');
  const grader = parts[4] && parts[4] !== 'null' ? parts[4] : null;
  if (!grader) return 'nm';
  const key = `${grader.toLowerCase()}${parts[5]}`;
  return C.SLABS[key] ? key : null;
}

/** The product ids a card's details come from: { raw, slabs: { psa10: id, ... } }. */
function detailIds(match) {
  const raw = C.withGrade(match.product_id, null, null);
  const slabs = Object.fromEntries(Object.entries(C.SLABS).map(([key, [grader, grade]]) => [key, C.withGrade(match.product_id, grader, grade)]));
  return { raw, slabs };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One product's market figures: { price, change7, change30, sales7, sales30 }; changes are fractions (0.08 is 8%). */
function marketOf(p) {
  return {
    price: C.toPrice(p.marketPrice),
    change7: num(p.priceChange7dPercent) === null ? null : p.priceChange7dPercent / 100,
    change30: num(p.priceChange30dPercent) === null ? null : p.priceChange30dPercent / 100,
    sales7: num(p.sales7d),
    sales30: num(p.sales30d),
  };
}

/**
 * Comps' details for a card from get_product_details products (any order; ids the connector didn't know are skipped).
 * - prices: { nm, lp, mp, hp, psa10 ... ace10 } as { value, lowData, lastSold }; lowData means under 2 sales in 30 days.
 * - market: the same keys as marketOf(); the raw conditions share the raw card's change and sales figures.
 * - pop: PSA { total, counts: null, gemRate }, since the connector has no count per grade; null without PSA data.
 * - sales: always empty, as the connector has no individual eBay listings.
 * - pages: each grade's page on Pulse ({ nm, psa10, ... }); a slab's page lists its sales on other marketplaces.
 */
function detailsFrom(match, products) {
  const byId = new Map((products || []).map((p) => [p.productId, p]));
  const { raw, slabs } = detailIds(match);
  const rawProduct = byId.get(raw) || null;
  const rawMarket = rawProduct ? marketOf(rawProduct) : null;
  const prices = {};
  const market = {};
  const pages = {};
  if (rawProduct && pageUrl(rawProduct.url)) pages.nm = pageUrl(rawProduct.url);
  for (const c of C.CONDITIONS) {
    const byCondition = rawProduct && rawProduct.pricesByCondition;
    const value = byCondition ? C.toPrice(byCondition[c]) : c === 'nm' && rawProduct ? C.toPrice(rawProduct.marketPrice) : null;
    prices[c] = { value, lowData: !rawMarket || !(rawMarket.sales30 >= THIN), lastSold: null };
    market[c] = rawMarket ? { ...rawMarket, price: value } : null;
  }
  for (const [key, id] of Object.entries(slabs)) {
    const product = byId.get(id);
    const m = product ? marketOf(product) : null;
    prices[key] = { value: m ? m.price : null, lowData: !m || !(m.sales30 >= THIN), lastSold: null };
    market[key] = m;
    if (product && pageUrl(product.url)) pages[key] = pageUrl(product.url);
  }
  const pop = rawProduct && rawProduct.gradedPopulation && rawProduct.gradedPopulation.byGrader;
  const psa = pop && pop.psa;
  return {
    match,
    prices,
    market,
    pop: psa && psa.total > 0 ? { total: psa.total, counts: null, gemRate: psa.grade10Probability } : null,
    sales: [],
    slug: rawProduct ? slugFromUrl(rawProduct.url) : null,
    pages,
  };
}

module.exports = { languageOf, slugFromUrl, pageUrl, productToMatch, gradeKeyOf, detailIds, marketOf, detailsFrom };
