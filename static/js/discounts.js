// discounts.js — bulk-discount rules and draft pricing.

import { round, fmtQty } from './utils.js';
import { LEX } from './lexicon.js';

export function bestRule(p, qty) {
  let pct = 0;
  for (const r of p.discountRules || []) if (qty >= r.minQty && r.pct > pct) pct = r.pct;
  return pct;
}

export function rulesText(p, name) {
  if (!p.discountRules?.length) return '';
  return `${name}: ` + p.discountRules.map(r => `${fmtQty(r.minQty, p.unit)}+ ${r.pct}%`).join(', ');
}

/** Apply the best standard rule to each OK line. Returns the lines that improved. */
export function applyBest(draft, products) {
  const applied = [];
  for (const l of draft.lines) {
    if (l.status !== 'ok') continue;
    const p = products.find(x => x.id === l.productId);
    const pct = bestRule(p, l.qty);
    if (pct > (l.discountPct || 0)) { l.discountPct = pct; applied.push({ lid: l.lid, productId: p.id, pct }); }
  }
  return applied;
}

/** An agreed (negotiated) price holds only while the quantity is the one agreed. */
export const hasOffer = l => l.offerNet != null && l.offerQty === l.qty;

/** A rule discount must drop again if the quantity falls below its threshold. */
export function refreshRules(draft, products) {
  for (const l of draft.lines) {
    if (l.status !== 'ok' || hasOffer(l)) continue;
    if (l.offerNet != null) { delete l.offerNet; delete l.offerQty; delete l.threadId; }
    const p = products.find(x => x.id === l.productId);
    if (l.discountPct && bestRule(p, l.qty) < l.discountPct) l.discountPct = bestRule(p, l.qty);
  }
}

/** Line prices. Discounted lines are rounded down to whole rupees (₹1,092.50 → ₹1,092). */
export function priceDraft(draft, products) {
  const lines = draft.lines.map(l => {
    const p = l.productId ? products.find(x => x.id === l.productId) : null;
    if (l.status !== 'ok' || !p) return { ...l, unit: p?.unit, price: p?.price || 0, gross: 0, disc: 0, net: 0 };
    const gross = round(l.qty * p.price);
    if (hasOffer(l)) {
      const net = round(l.offerNet);
      return { ...l, unit: p.unit, price: p.price, gross, disc: round(gross - net), net, discountPct: round((1 - net / gross) * 100, 1) };
    }
    const net = l.discountPct ? Math.floor(round(gross * (1 - l.discountPct / 100))) : gross;
    return { ...l, unit: p.unit, price: p.price, gross, disc: round(gross - net), net };
  });
  const ok = lines.filter(l => l.status === 'ok');
  const subtotal = round(ok.reduce((s, l) => s + l.gross, 0));
  const discount = round(ok.reduce((s, l) => s + l.disc, 0));
  return { lines, subtotal, discount, total: round(subtotal - discount) };
}

const PCT_RE = /(\d+(?:\.\d+)?)\s*(?:%|percent|per cent|sathaveetham|sadhaveedham|சதவீதம்)/i;

export function extractPct(text) {
  const m = String(text).match(PCT_RE);
  if (m) return parseFloat(m[1]);
  // Spoken Tamil numbers: "aaru percent"
  const toks = String(text).toLowerCase().split(/\s+/);
  const i = toks.findIndex(t => /^(percent|%|சதவீதம்)$/.test(t));
  if (i > 0 && LEX.NUMBERS.has(toks[i - 1])) return LEX.NUMBERS.get(toks[i - 1]);
  return null;
}
