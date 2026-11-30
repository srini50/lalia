// memory.js — order history for regular customers.
//
// Co-purchase suggestions and reorder reminders come from past orders. They are
// only ever offered as prompts; the engine never adds an item without a "yes".

import { DAY } from './utils.js';

export const history = (s, cid) => s.orders.filter(o => o.customerId === cid).sort((a, b) => a.ts - b.ts);

/** Most common quantity this customer buys of a product. */
export function typicalQty(s, cid, pid) {
  const counts = new Map();
  for (const o of history(s, cid)) for (const i of o.items) if (i.productId === pid) counts.set(i.qty, (counts.get(i.qty) || 0) + 1);
  if (!counts.size) return s.products.find(p => p.id === pid)?.defaultQty ?? 1;
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

/** "You usually order curd and bread with milk": products bought in ≥50% of orders containing the base. */
export function coPurchase(s, cid, baseIds, exclude = new Set()) {
  const orders = history(s, cid);
  let best = null;
  for (const base of baseIds) {
    const withBase = orders.filter(o => o.items.some(i => i.productId === base));
    if (withBase.length < 3) continue;
    const counts = new Map();
    for (const o of withBase) for (const i of o.items) if (i.productId !== base) counts.set(i.productId, (counts.get(i.productId) || 0) + 1);
    const items = [...counts]
      .map(([pid, c]) => ({ pid, ratio: c / withBase.length }))
      .filter(x => x.ratio >= 0.5 && !exclude.has(x.pid) && (s.products.find(p => p.id === x.pid)?.stock ?? 0) > 0)
      .sort((a, b) => b.ratio - a.ratio)
      .slice(0, 2);
    const score = items.reduce((a, x) => a + x.ratio, 0);
    if (items.length && (!best || score > best.score)) best = { base, items: items.map(x => x.pid), score };
  }
  return best;
}

/**
 * Products whose usual buying interval has passed. Only stock-up items (bought
 * about weekly or less often) count; daily items are covered by co-purchase.
 */
export function reorderDue(s, cid, now = Date.now()) {
  const byProduct = new Map();
  for (const o of history(s, cid)) for (const i of o.items) {
    if (!byProduct.has(i.productId)) byProduct.set(i.productId, []);
    byProduct.get(i.productId).push(o.ts);
  }
  const due = [];
  for (const [pid, times] of byProduct) {
    const days = [...new Set(times.map(t => Math.floor(t / DAY)))].sort((a, b) => a - b);
    if (days.length < 3) continue;
    const avg = (days[days.length - 1] - days[0]) / (days.length - 1);
    const since = (now - Math.max(...times)) / DAY;
    if (avg >= 7 && since >= avg) due.push({ pid, days: Math.floor(since), avg: Math.round(avg), qty: typicalQty(s, cid, pid), ratio: since / avg });
  }
  return due.sort((a, b) => b.ratio - a.ratio);
}

/** Summary for the side panel. */
export function profile(s, cid) {
  const orders = history(s, cid);
  const freq = new Map();
  for (const o of orders) for (const i of o.items) freq.set(i.productId, (freq.get(i.productId) || 0) + 1);
  const regulars = [...freq].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([pid, n]) => ({ pid, n }));
  return { orders: orders.length, regulars, due: reorderDue(s, cid), last: orders[orders.length - 1] };
}
