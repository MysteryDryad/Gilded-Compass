// Totals per seller and per item type. Runs in the browser (so the free Worker never does heavy work)
// and in node for tests: node test.js
(function (root) {
  'use strict';
  const ONE = '$1 items';

  // Price per item: cost_each, or cost_total split by quantity.
  function eachPrice(items, ce, ct) {
    const qty = items.reduce((s, i) => s + Number(i[1]), 0);
    if (ce != null) return Number(ce);
    if (ct != null && qty) return Number(ct) / qty;
    return null;
  }

  // purchases: [ts, seller, [[itemId, qty]], cost_each, cost_total]; itemTypes: id -> [name, type, sub_type]
  // Each seller: tot = [purchases, items, spent], t = { type: [purchases, items, spent] }, last = newest purchase.
  // "$1 items" is a pseudo type (price per item $1 or less); it never changes the overall totals.
  function aggregate(purchases, itemTypes) {
    const by = new Map();
    let first = 0, last = 0;
    for (const p of purchases) {
      const ts = Number(p[0]) || 0, id = Number(p[1]), items = p[2] || [], each = eachPrice(items, p[3], p[4]);
      if (ts && (!first || ts < first)) first = ts;
      if (ts > last) last = ts;
      let s = by.get(id);
      if (!s) by.set(id, s = { id, last: 0, tot: [0, 0, 0], t: {} });
      if (ts > s.last) s.last = ts;
      s.tot[0]++;
      const seen = new Set();
      let qtyAll = 0, spentAll = 0;
      for (const [itemId, q] of items) {
        const qty = Number(q), spent = each == null ? 0 : each * qty;
        const type = (itemTypes && itemTypes[itemId] && itemTypes[itemId][1]) || 'Unknown';
        const t = s.t[type] || (s.t[type] = [0, 0, 0]);
        if (!seen.has(type)) { t[0]++; seen.add(type); }
        t[1] += qty; t[2] += spent;
        qtyAll += qty; spentAll += spent;
      }
      s.tot[1] += qtyAll; s.tot[2] += spentAll;
      if (each != null && each <= 1) {
        const t = s.t[ONE] || (s.t[ONE] = [0, 0, 0]);
        t[0]++; t[1] += qtyAll; t[2] += spentAll;
      }
    }
    const sellers = [...by.values()].sort(byRank);
    for (const s of sellers) { s.tot[2] = Math.round(s.tot[2]); for (const k in s.t) s.t[k][2] = Math.round(s.t[k][2]); }
    return { sellers, first, last, count: purchases.length };
  }
  // Totals per seller for several item types and/or single items at once (the page's item-type and item filters): a purchase
  // counts once if any of its items is one of `types` or one of `itemIds`; items and spent count only those items. "$1 items"
  // in `types` takes every item of a $1-or-less purchase. Returns Map seller -> [purchases, items, spent].
  function forTypes(purchases, itemTypes, types, itemIds) {
    const want = new Set(types), one = want.has(ONE), ids = new Set([...(itemIds || [])].map(Number)), by = new Map();
    for (const p of purchases) {
      const items = p[2] || [], each = eachPrice(items, p[3], p[4]);
      const cheap = one && each != null && each <= 1;
      let hit = false, qty = 0, spent = 0;
      for (const [itemId, q] of items) {
        const type = (itemTypes && itemTypes[itemId] && itemTypes[itemId][1]) || 'Unknown';
        if (cheap || want.has(type) || ids.has(Number(itemId))) { hit = true; qty += Number(q); spent += each == null ? 0 : each * Number(q); }
      }
      if (!hit) continue;
      const id = Number(p[1]);
      const v = by.get(id) || [0, 0, 0];
      v[0]++; v[1] += qty; v[2] += spent;
      by.set(id, v);
    }
    for (const v of by.values()) v[2] = Math.round(v[2]);
    return by;
  }
  // Rank: purchases, then items, then lower id.
  function byRank(a, b) { return b.tot[0] - a.tot[0] || b.tot[1] - a.tot[1] || a.id - b.id; }

  const api = { ONE, aggregate, forTypes, eachPrice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GCAgg = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
