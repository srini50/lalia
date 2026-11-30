// negotiation.js — negotiation threads and offers (customers and suppliers).
//
// A thread keeps the whole price discussion for one request: who asked, for what,
// every message (voice notes with transcripts) and every offer, in time order.
// Threads are never deleted; closed ones stay searchable.
//
//   thread  { id, kind:'customer'|'supplier', customerId|supplierId, lines[], original,
//             status:'Open'|'Countered'|'Accepted'|'Rejected'|'Expired', offers[], messages[],
//             requested, unread, waitingSince, final, orderId, … }
//   offer   { id, by:'lalia'|'vendor'|'supplier'|'shop', amount, rate?, pct, ts, validUntil,
//             status:'active'|'superseded'|'accepted'|'declined'|'expired', reason, note }
//
// The engine (customer side) and the dashboards both use these helpers, so every
// view reads the same numbers from the same state.

import { round, uid, startOfToday, DAY } from './utils.js';

export const OFFER_TTL = 2 * 3600000;       // customer offers are valid for 2 hours
export const SUPPLIER_TTL = 24 * 3600000;   // supplier quotes for a day
export const STATUSES = ['Open', 'Countered', 'Accepted', 'Rejected', 'Expired'];
export const isOpen = t => t.status === 'Open' || t.status === 'Countered';

/** Per-product guardrails: lowest price per unit, max %, and how far Lalia may go on her own. */
export function guard(p) {
  const maxPct = p?.maxDiscount || 0;
  const rulePct = Math.max(0, ...((p?.discountRules) || []).map(r => r.pct));
  const minPrice = p?.minPrice != null && p.minPrice !== '' ? Number(p.minPrice) : round((p?.price || 0) * (1 - maxPct / 100), 2);
  const autoPct = Math.min(p?.autoPct != null && p.autoPct !== '' ? Number(p.autoPct) : rulePct, maxPct || rulePct);
  return { minPrice, maxPct, rulePct, autoPct };
}

export const floorRupee = n => Math.floor(round(n, 2));
export const pctOff = (orig, amt) => (orig ? round((1 - amt / orig) * 100, 1) : 0);

/** original, floor (lowest allowed by the rules) and auto (lowest Lalia may offer herself). */
export function limits(t, products) {
  let floor = 0, auto = 0;
  for (const l of t.lines) {
    const p = products.find(x => x.id === l.productId);
    const g = guard(p || { price: l.price });
    floor += l.qty * g.minPrice;
    auto += floorRupee(l.gross * (1 - g.autoPct / 100));
  }
  floor = Math.ceil(round(floor, 2));
  return { original: t.original, floor, auto: Math.max(auto, floor) };
}

export const activeOffer = t => [...t.offers].reverse().find(o => o.status === 'active') || null;
export const lastOffer = t => t.offers[t.offers.length - 1] || null;
export const acceptedOffer = t => t.offers.find(o => o.status === 'accepted') || null;

/** Snapshot of order lines for a thread. */
export function linesFrom(okLines, products) {
  return okLines.map(l => {
    const p = products.find(x => x.id === l.productId);
    return { productId: p.id, name: p.name, qty: l.qty, unit: p.unit, price: p.price, gross: round(l.qty * p.price) };
  });
}

export function newThread(s, fields) {
  const now = Date.now();
  const kind = fields.kind || 'customer';
  if (kind === 'supplier') s.seq.supplierThread = (s.seq.supplierThread || 0) + 1;
  else s.seq.thread = (s.seq.thread || 100) + 1;
  const t = {
    id: kind === 'supplier' ? 'SN-' + s.seq.supplierThread : 'NG-' + s.seq.thread,
    kind, status: 'Open', offers: [], messages: [], unread: 0, waitingSince: null, requested: null,
    createdTs: now, updatedTs: now, closedTs: null, final: null, orderId: null, ...fields,
  };
  s.threads.push(t);
  return t;
}

export function addMsg(t, msg) {
  const m = { id: uid('tm'), ts: Date.now(), ...msg };
  t.messages.push(m);
  t.updatedTs = m.ts;
  return m;
}

/** New offer; any earlier active offer in the thread is superseded. */
export function addOffer(t, { by, amount, rate = null, reason = 'counter', note = '', ttl = OFFER_TTL, ts = Date.now() }) {
  t.offers.forEach(o => { if (o.status === 'active') o.status = 'superseded'; });
  const o = { id: uid('of'), by, amount: round(amount, 2), rate: rate != null ? round(rate, 2) : null, pct: pctOff(t.original, amount), ts, validUntil: ts + ttl, status: 'active', reason, note };
  t.offers.push(o);
  t.updatedTs = ts;
  return o;
}

export function close(t, status, by) {
  t.status = status;
  t.closedTs = Date.now();
  t.closedBy = by;
  t.unread = 0;
  t.waitingSince = null;
  if (status !== 'Accepted') t.offers.forEach(o => { if (o.status === 'active') o.status = status === 'Expired' ? 'expired' : 'declined'; });
}

/** Split an agreed amount across lines in proportion to their value (whole rupees if the deal is). */
export function distribute(lines, amount) {
  const original = lines.reduce((a, l) => a + l.gross, 0);
  const whole = Number.isInteger(round(amount, 2));
  const out = {};
  let used = 0;
  lines.forEach((l, i) => {
    const share = l.gross * amount / original;
    const net = i === lines.length - 1 ? round(amount - used, 2) : whole ? Math.round(share) : round(share, 2);
    out[l.productId] = net;
    used = round(used + net, 2);
  });
  return out;
}

/** "25 kg Rice" or "5 items". */
export function itemsText(t, products, nameOf = p => p.name.replace(/\s*\(.*?\)/, '')) {
  if (t.lines.length === 1) {
    const l = t.lines[0];
    const p = products.find(x => x.id === l.productId);
    return { qty: l.qty, unit: l.unit, name: p ? nameOf(p) : l.name, single: true };
  }
  return { n: t.lines.length, names: t.lines.map(l => { const p = products.find(x => x.id === l.productId); return p ? nameOf(p) : l.name; }), single: false };
}

// ── Stats ───────────────────────────────────────────────────
export function stats(s) {
  const cust = s.threads.filter(t => t.kind === 'customer');
  const today = startOfToday();
  const accepted = cust.filter(t => t.status === 'Accepted' && t.final != null);
  const made = cust.flatMap(t => t.offers.filter(o => o.by === 'lalia' || o.by === 'vendor'));
  const acceptedOffers = made.filter(o => o.status === 'accepted').length;
  const given = accepted.reduce((a, t) => a + (t.original - t.final), 0);
  const avgPct = accepted.length ? accepted.reduce((a, t) => a + pctOff(t.original, t.final), 0) / accepted.length : 0;
  const sup = s.threads.filter(t => t.kind === 'supplier');
  const supSaved = sup.filter(t => t.status === 'Accepted').reduce((a, t) => a + (t.offers[0].amount - t.final), 0);
  return {
    open: cust.filter(isOpen).length,
    waiting: s.threads.filter(t => t.waitingSince && isOpen(t)).length,
    acceptedToday: accepted.filter(t => t.closedTs >= today).length,
    avgPct: round(avgPct, 1),
    given: round(given, 2),
    made: made.length,
    acceptedOffers,
    conversion: made.length ? Math.round((acceptedOffers / made.length) * 100) : 0,
    supplierOpen: sup.filter(isOpen).length,
    supplierSaved: round(supSaved, 2),
  };
}

// ── Demo seed ───────────────────────────────────────────────
// 3 open threads (rice bulk, oil 5 L tin, hostel monthly order), 2 closed threads
// and 1 supplier negotiation (onion 50 kg from a wholesaler).
export function seedNegotiations(products, orders) {
  const now = Date.now();
  const M = 60000;
  const P = id => products.find(p => p.id === id);
  const s = { threads: [], seq: { thread: 100, supplierThread: 0 } };
  const line = (id, qty) => { const p = P(id); return { productId: id, name: p.name, qty, unit: p.unit, price: p.price, gross: round(qty * p.price) }; };
  // Seed entries are written in time order, so the last one sets updatedTs.
  const at = (t, ts, fn) => { const r = fn(); r.ts = ts; t.updatedTs = ts; return r; };
  const make = (fields, ts) => {
    const t = newThread(s, fields);
    t.original = round(t.lines.reduce((a, l) => a + l.gross, 0), 2);
    t.createdTs = ts; t.updatedTs = ts;
    return t;
  };
  const msg = (t, ts, m) => at(t, ts, () => addMsg(t, m));
  const offer = (t, ts, o) => at(t, ts, () => addOffer(t, { ttl: t.kind === 'supplier' ? SUPPLIER_TTL : OFFER_TTL, ...o, ts }));
  const lalia = (t, ts, amount, reason, text) => {
    const o = offer(t, ts, { by: 'lalia', amount, reason });
    msg(t, ts, { from: 'lalia', kind: 'offer', offerId: o.id, text, lang: 'tanglish' });
    return o;
  };

  // Closed 1 · Lakshmi Paati · rice 10 kg, 15 days ago · bulk 3% accepted
  const riceOrder = orders.filter(o => o.customerId === 'lakshmi' && o.items.some(i => i.productId === 'rice')).pop();
  if (riceOrder) {
    const ts = riceOrder.ts - 6 * M;
    const t = make({ customerId: 'lakshmi', lines: [line('rice', 10)] }, ts);
    msg(t, ts, { from: 'customer', kind: 'voice', text: 'Pathu kilo arisi, konjam kammi pannunga', via: 'mic' });
    const o = lalia(t, ts + 5000, 446, 'bulk', '10 kg Arisi: ₹460 → ₹446 (3% bulk discount). Seriya?');
    msg(t, ts + 60000, { from: 'customer', kind: 'voice', text: 'Seri', via: 'mic' });
    o.status = 'accepted';
    Object.assign(t, { status: 'Accepted', final: 446, orderId: riceOrder.id, closedTs: ts + 60000, closedBy: 'customer' });
    msg(t, ts + 61000, { from: 'system', kind: 'event', text: `Accepted ₹446 · added to order ${riceOrder.id}` });
    const it = riceOrder.items.find(i => i.productId === 'rice');
    it.discountPct = 3; it.disc = 14; it.net = 446;
    riceOrder.discount = 14; riceOrder.total = round(riceOrder.subtotal - 14, 2);
    riceOrder.negotiation = { threadId: t.id, original: 460, amount: 446 };
  }

  // Closed 2 · Hostel · 120 eggs, 3 days ago · vendor countered ₹800, customer declined
  {
    const ts = startOfToday() - 3 * DAY + 7 * 3600000;
    const t = make({ customerId: 'hostel', lines: [line('eggs', 120)] }, ts);
    msg(t, ts, { from: 'customer', kind: 'voice', text: '120 muttai, 750 ku tharuveengala?', via: 'mic' });
    t.requested = { amount: 750, pct: pctOff(840, 750) };
    msg(t, ts + 4000, { from: 'lalia', kind: 'event', text: 'Asked ₹750 (10.7% off). No bulk rule on eggs, sent to the shop owner.' });
    const o = offer(t, ts + 9 * M, { by: 'vendor', amount: 800, note: '800 final, idhuku mela kammi panna mudiyaadhu.' });
    msg(t, ts + 9 * M, { from: 'vendor', kind: 'voice', offerId: o.id, text: '800 final, idhuku mela kammi panna mudiyaadhu.', lang: 'tanglish' });
    msg(t, ts + 15 * M, { from: 'customer', kind: 'voice', text: 'Illa, 780 ku thaan venum. Vendaam.', via: 'mic' });
    o.status = 'declined';
    Object.assign(t, { status: 'Rejected', closedTs: ts + 15 * M, closedBy: 'customer' });
    msg(t, ts + 15 * M + 1000, { from: 'system', kind: 'event', text: 'Customer declined ₹800' });
  }

  // Open 1 · Lakshmi Paati · 5 L oil tin · Lalia gave bulk 2%, then her own 3% limit (waiting for the customer)
  {
    const ts = now - 50 * M;
    const t = make({ customerId: 'lakshmi', lines: [line('oil', 5)] }, ts);
    msg(t, ts, { from: 'customer', kind: 'voice', text: 'Anju litre ennai tin, kammi pannuveengala?', via: 'mic' });
    lalia(t, ts + 4000, 735, 'bulk', '5 L Ennai: ₹750 → ₹735 (2% bulk discount). Seriya?');
    msg(t, now - 48 * M, { from: 'customer', kind: 'voice', text: 'Innum konjam kammi panna mudiyuma?', via: 'mic' });
    lalia(t, now - 48 * M + 4000, 727, 'auto', 'Konjam innum kammi panna mudiyum: 5 L Ennai ₹727 (₹750-la 3% kammi). Seriya?');
    t.status = 'Countered';
  }

  // Open 2 · Annapoorna Mess · rice 50 kg · asked ₹2,100, above the rules (waiting for the vendor)
  {
    const ts = now - 20 * M;
    const t = make({ customerId: 'annapoorna', lines: [line('rice', 50)] }, ts);
    msg(t, ts, { from: 'customer', kind: 'voice', text: 'Aimbathu kilo arisi edutha evlo kammi pannuveenga?', via: 'mic' });
    lalia(t, ts + 4000, 2185, 'bulk', '50 kg Arisi: ₹2,300 → ₹2,185 (5% bulk discount). Seriya?');
    msg(t, now - 14 * M, { from: 'customer', kind: 'voice', text: 'Innum konjam kammi panna mudiyuma? 2100 ku kudunga.', via: 'mic' });
    t.requested = { amount: 2100, pct: pctOff(2300, 2100) };
    msg(t, now - 14 * M + 3000, { from: 'lalia', kind: 'event', text: 'Asked ₹2,100 (8.7% off), above Lalia’s 5% limit. Sent to the shop owner.' });
    Object.assign(t, { status: 'Open', unread: 1, waitingSince: now - 14 * M, escalated: true });
  }

  // Open 3 · Sri Murugan Hostel · monthly order · asks ₹13,000 for everything
  {
    const ts = now - 6 * M;
    const t = make({ customerId: 'hostel', lines: [line('rice', 100), line('toordal', 20), line('oil', 20), line('atta', 40), line('sugar', 25)] }, ts);
    msg(t, ts, { from: 'customer', kind: 'voice', text: 'Indha maasam monthly order: 100 kilo arisi, 20 kilo paruppu, 20 litre ennai, 40 kilo atta, 25 kilo sakkarai. Evlo aagum?', via: 'mic' });
    lalia(t, ts + 5000, 13650, 'bulk', 'Monthly order (5 porul): ₹14,125 → ₹13,650 (bulk discount). Seriya?');
    msg(t, now - 3 * M, { from: 'customer', kind: 'voice', text: 'Monthly order full-a unga kitta dhaan. 13,000 ku mudichu kudunga.', via: 'mic' });
    t.requested = { amount: 13000, pct: pctOff(t.original, 13000) };
    msg(t, now - 3 * M + 3000, { from: 'lalia', kind: 'event', text: 'Asked ₹13,000 (8% off) for the monthly order, above the auto limit. Sent to the shop owner.' });
    Object.assign(t, { status: 'Open', unread: 1, waitingSince: now - 3 * M, escalated: true });
  }

  // Supplier · Murugan Traders · onion 50 kg · their counter ₹26.50/kg (waiting for the shop)
  {
    const ts = now - 3 * 3600000;
    const t = make({ kind: 'supplier', supplierId: 'murugan', lines: [line('onion', 50)], delivery: new Date(startOfToday() + DAY + 6 * 3600000).toISOString().slice(0, 10) }, ts);
    t.original = 1400;
    const q1 = offer(t, ts, { by: 'supplier', amount: 1400, rate: 28 });
    msg(t, ts, { from: 'supplier', kind: 'voice', offerId: q1.id, text: 'Vengayam kilo irupathettu rooba, aimbathu kilo.', lang: 'tanglish' });
    const q2 = offer(t, ts + 5 * M, { by: 'shop', amount: 1250, rate: 25 });
    msg(t, ts + 5 * M, { from: 'shop', kind: 'voice', offerId: q2.id, text: 'Irupathanju rooba-ku tharuveengala? Weekly vaanguvom.', lang: 'tanglish' });
    const q3 = offer(t, now - 40 * M, { by: 'supplier', amount: 1325, rate: 26.5 });
    msg(t, now - 40 * M, { from: 'supplier', kind: 'voice', offerId: q3.id, text: 'Irupathaaru arai, last price. Naalaikku kaalaila delivery.', lang: 'tanglish' });
    Object.assign(t, { status: 'Countered', unread: 1, waitingSince: now - 40 * M });
  }

  return s;
}
