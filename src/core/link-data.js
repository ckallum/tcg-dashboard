// What the Whatnot link saves and sends, built from Pulse connector data.
const crypto = require('node:crypto');
const C = require('./comps.js');
const K = require('./connector.js');

// The grades the userscript's table shows.
const SCRIPT_GRADES = ['nm', 'lp', 'mp', 'hp', 'psa10', 'psa9', 'psa8', 'ace10'];

/** The price-list id for a card seen on a show: the same card on the same show keeps updating one row. */
function lookupIdFor(productId, showUrl) {
  let show = '';
  try {
    show = new URL(showUrl).pathname;
  } catch (err) {
    show = '';
  }
  return `wn-${crypto.createHash('sha1').update(`${show}|${productId}`).digest('hex').slice(0, 16)}`;
}

/**
 * A price-list entry, with its snapshot, for a card the Whatnot script looked up.
 * - grade: the listing's condition ('nm', 'lp', ...) when it says one; anything else is priced as NM.
 * - listing: { title, url } of the stream listing, when known.
 * - own: your sold prices still in use (C.currentOwnPrices); the label price uses the condition's, as the app does.
 */
function lookupEntry(details, { grade, listing, own } = {}, now = new Date()) {
  const m = details.match;
  const l = listing || {};
  const condition = C.CONDITIONS.includes(grade) ? grade : 'nm';
  const pulse = details.prices[condition] ? details.prices[condition].value : null;
  const yours = own && own[condition] ? own[condition].gbp : null;
  const labelFrom = yours ? 'own' : pulse ? 'pulse' : null;
  return {
    id: lookupIdFor(m.product_id, l.url),
    at: now.toISOString(),
    how: l.title ? `Whatnot: ${l.title}` : 'Whatnot',
    productId: C.withGrade(m.product_id, null, null),
    card: { name: m.card_name, set: m.set_name, number: m.card_number, language: m.language, variant: C.variantOf(m.product_id), edition: C.editionOf(m.product_id) },
    condition,
    labelPrice: labelFrom ? C.roundLabel(yours || pulse) : null,
    labelFrom,
    salesUsed: 0,
    lastSold: null,
    pulsePrice: pulse,
    psa10: details.prices.psa10 ? details.prices.psa10.value : null,
    snapshot: {
      matches: [m],
      selected: 0,
      slugs: details.slug ? { [m.product_id]: details.slug } : {},
      details: { [m.product_id]: details },
      gradeInputs: null,
    },
  };
}

/** The prices the userscript shows: { grade: { value, lowData, change30, sales30 } } and PSA population. */
function scriptView(details) {
  const prices = {};
  for (const g of SCRIPT_GRADES) {
    const p = details.prices[g] || { value: null, lowData: true };
    const m = details.market ? details.market[g] : null;
    prices[g] = { value: p.value, lowData: p.lowData, change30: m ? m.change30 : null, sales30: m ? m.sales30 : null };
  }
  const pop = details.pop;
  return {
    prices,
    pop: pop ? { total: pop.total, psa10: Math.round(pop.total * pop.gemRate), gemRate: pop.gemRate } : null,
    slug: details.slug || null,
  };
}

/** The Pulse product ids that value a list of purchases: the raw card for raw grades, the slab for slab grades. */
function valueIds(purchases) {
  const ids = new Set();
  for (const p of purchases) {
    if (!p.productId || p.kind === 'sealed') continue;
    const slab = C.SLABS[p.grade];
    ids.add(slab ? C.withGrade(p.productId, slab[0], slab[1]) : C.withGrade(p.productId, null, null));
  }
  return [...ids];
}

/**
 * The prices to record from get_product_details products: [{ cardId, grade, value }].
 * - A raw card gives a price for each condition; a slab gives its own grade's price.
 */
function pricesFromProducts(products) {
  const out = [];
  for (const p of products) {
    const grade = K.gradeKeyOf(p.productId);
    if (!grade) continue;
    const cardId = C.withGrade(p.productId, null, null);
    if (grade === 'nm') {
      const byCondition = p.pricesByCondition || { nm: p.marketPrice };
      for (const c of C.CONDITIONS) {
        const v = C.toPrice(byCondition[c]);
        if (v) out.push({ cardId, grade: c, value: v });
      }
    } else {
      const v = C.toPrice(p.marketPrice);
      if (v) out.push({ cardId, grade, value: v });
    }
  }
  return out;
}

module.exports = { SCRIPT_GRADES, lookupIdFor, lookupEntry, scriptView, valueIds, pricesFromProducts };
