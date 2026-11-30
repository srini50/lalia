// purchasing.js — vendors, purchase orders, rate history and the credit ledger.
//
//   vendor  { id, name, kind, aliases[], items[], creditDays, … }
//   po      { id, vendorId, status, version, versions[], lines[], delivery, log[], messages[], ack, grn, … }
//   line    { lid, productId, raw, qty, unit, rate, conf, level:'sure'|'check'|'unclear', notes[], ladder[], … }
//   ledger  { id, party:'vendor'|'customer', partyId, type, amount, ts, due, ref, note, proof }
//
// Everything a vendor call produces ends up here as a written record.

import { round, uid, startOfToday, DAY } from './utils.js';

export const PO_STATUSES = ['Draft', 'Revising', 'Confirmed', 'Disputed', 'Acknowledged', 'Received', 'Cancelled'];
export const OPEN_PO = ['Draft', 'Revising', 'Confirmed', 'Disputed', 'Acknowledged'];

export const SEED_VENDORS = [
  { id: 'murugan', name: 'Murugan Traders', ta: 'முருகன் டிரேடர்ஸ்', kind: 'Vegetable mandi', place: 'Koyambedu market', contact: 'Murugan',
    phone: '+91 90000 20001', avatar: '🥬', aliases: ['murugan traders', 'murugan trader', 'murugan anna', 'murugan'],
    items: ['onion', 'potato', 'tomato', 'carrot', 'brinjal', 'greenchilli', 'coriander', 'spinach', 'coconut', 'banana', 'ginger'], creditDays: 7 },
  { id: 'kaveri', name: 'Sri Kaveri Rice Mill', ta: 'ஸ்ரீ காவேரி ரைஸ் மில்', kind: 'Rice mill', place: 'Thanjavur', contact: 'Ramasamy',
    phone: '+91 90000 20002', avatar: '🌾', aliases: ['kaveri rice mill', 'kaveri mill', 'kaveri', 'rice mill'],
    items: ['rice', 'toordal', 'moongdal', 'atta', 'rava', 'sugar'], creditDays: 15 },
  { id: 'selvam', name: 'Selvam Milk Agency', ta: 'செல்வம் பால் ஏஜென்சி', kind: 'Milk agent', place: 'Gandhi Nagar', contact: 'Selvam',
    phone: '+91 90000 20003', avatar: '🥛', aliases: ['selvam milk agency', 'selvam agency', 'selvam', 'milk agent', 'paal agent'],
    items: ['milk', 'aavin-milk', 'arokya-milk', 'curd', 'ghee', 'eggs', 'bread'], creditDays: 7 },
  { id: 'balaji', name: 'Balaji Distributors', ta: 'பாலாஜி டிஸ்ட்ரிபியூட்டர்ஸ்', kind: 'FMCG distributor', place: 'Madurai Road', contact: 'Venkatesh',
    phone: '+91 90000 20004', avatar: '📦', aliases: ['balaji distributors', 'balaji distributor', 'balaji'],
    items: ['oil', 'gingelly', 'sugar', 'salt', 'tea', 'coffee', 'biscuits', 'soap', 'detergent', 'chillipowder', 'turmeric', 'tamarind', 'rice', 'atta'], creditDays: 21 },
];

// Past purchases: [day, [[productId, qty, rate], …], paid]
const HISTORY = {
  murugan: [
    [-52, [['onion', 50, 27], ['potato', 30, 30], ['tomato', 30, 24], ['ginger', 5, 110]], true],
    [-38, [['onion', 60, 28], ['potato', 25, 31], ['tomato', 30, 22], ['carrot', 10, 45]], true],
    [-24, [['onion', 50, 28], ['potato', 25, 31], ['tomato', 30, 26], ['ginger', 5, 115], ['greenchilli', 4, 60]], true],
    [-10, [['onion', 50, 28], ['potato', 25, 31], ['coriander', 30, 6], ['ginger', 5, 118]], false],
    [-3, [['tomato', 30, 25], ['brinjal', 15, 28], ['coconut', 40, 26], ['banana', 10, 45]], false],
  ],
  kaveri: [
    [-45, [['rice', 250, 40], ['toordal', 50, 138], ['atta', 50, 45]], true],
    [-30, [['rice', 250, 41], ['sugar', 100, 40], ['moongdal', 25, 110]], true],
    [-14, [['rice', 250, 41], ['toordal', 50, 140], ['atta', 50, 46], ['sugar', 100, 40.5]], false],
  ],
  selvam: [
    [-16, [['milk', 60, 50], ['curd', 40, 23], ['ghee', 10, 125], ['eggs', 300, 5.5]], true],
    [-9, [['milk', 60, 51], ['curd', 40, 24], ['bread', 25, 36], ['arokya-milk', 30, 54]], true],
    [-2, [['milk', 60, 52], ['curd', 40, 24], ['eggs', 300, 5.6]], false],
  ],
  balaji: [
    [-40, [['oil', 60, 128], ['tea', 30, 92], ['biscuits', 96, 22], ['soap', 48, 30]], true],
    [-21, [['oil', 60, 132], ['sugar', 100, 39.5], ['rice', 100, 42.5], ['detergent', 20, 85], ['salt', 50, 18]], true],
    [-7, [['oil', 60, 135], ['coffee', 30, 110], ['chillipowder', 40, 34], ['turmeric', 40, 22], ['atta', 50, 47]], false],
  ],
};

export const lineTotal = l => round((Number(l.qty) || 0) * (Number(l.rate) || 0), 2);
export const liveLines = po => po.lines.filter(l => !l.removed);
export const poTotal = po => round(liveLines(po).reduce((a, l) => a + lineTotal(l), 0), 2);
export const poNo = n => 'PO-' + String(n).padStart(3, '0');

export function snapshot(po) {
  return liveLines(po).map(l => ({ lid: l.lid, productId: l.productId, raw: l.raw, qty: l.qty, unit: l.unit, rate: l.rate }));
}

export function seedPurchasing(products, orders) {
  const today = startOfToday();
  const P = id => products.find(p => p.id === id);
  const pos = [], calls = [], ledger = [];
  let n = 0, led = 0;
  const L = (o) => { led++; ledger.push({ id: 'LG-' + led, proof: null, note: '', ...o }); };

  for (const v of SEED_VENDORS) {
    for (const [day, items, paid] of HISTORY[v.id]) {
      n++;
      const ts = today + day * DAY + 7 * 3600000;
      const lines = items.map(([pid, qty, rate]) => ({
        lid: uid('pl'), productId: pid, raw: P(pid).synonyms[0], qty, unit: P(pid).unit, rate, conf: 1, level: 'sure', notes: [],
        ladder: [{ rate, by: 'Vendor', ts, kind: 'quote' }],
      }));
      const po = {
        id: poNo(n), vendorId: v.id, status: 'Received', version: 1, lines, callIds: [],
        delivery: { date: new Date(ts + DAY).toISOString().slice(0, 10), slot: 'morning', text: 'next morning' },
        log: [], messages: [], ack: { status: 'acked', ts: ts + 1800000 }, createdTs: ts, updatedTs: ts + DAY, confirmedTs: ts, receivedTs: ts + DAY,
      };
      po.versions = [{ v: 1, ts, lines: snapshot(po), total: poTotal(po), delivery: po.delivery, reason: 'Original order' }];
      po.grn = { id: 'GRN-' + n, ts: ts + DAY, posted: true, postedTs: ts + DAY, lines: {}, bill: {}, turns: [] };
      lines.forEach(l => { po.grn.lines[l.lid] = { received: l.qty, damaged: 0, state: 'set' }; po.grn.bill[l.lid] = { qty: l.qty, rate: l.rate }; });
      po.payable = poTotal(po);
      pos.push(po);
      const rts = ts + DAY;
      L({ party: 'vendor', partyId: v.id, type: 'purchase', amount: po.payable, ts: rts, due: rts + v.creditDays * DAY, ref: po.id, note: `Goods received · ${po.id}` });
      if (paid) L({ party: 'vendor', partyId: v.id, type: 'payment', amount: po.payable, ts: rts + (v.creditDays - 2) * DAY, ref: po.id, note: 'Paid by UPI', method: 'UPI' });
    }
  }

  // Customer credit (kadan)
  const custOrder = (cid, near) => orders.filter(o => o.customerId === cid).sort((a, b) => Math.abs(a.ts - (today + near * DAY)) - Math.abs(b.ts - (today + near * DAY)))[0];
  const sale = (cid, day, dueDays) => {
    const o = custOrder(cid, day);
    if (!o) return;
    o.payment = { method: 'credit', ts: o.ts };
    L({ party: 'customer', partyId: cid, type: 'sale', amount: o.total, ts: o.ts, due: o.ts + dueDays * DAY, ref: o.id, note: `Kadan · ${o.id}`,
      proof: { text: 'Kadan-la ezhudhikonga, maasa kadaisila tharen', via: 'mic' } });
  };
  sale('lakshmi', -5, 15);
  sale('lakshmi', -11, 15);
  sale('hostel', -20, 15);
  sale('hostel', -12, 15);
  sale('annapoorna', -8, 10);
  const hostelPaid = ledger.filter(e => e.partyId === 'hostel').reduce((a, e) => a + e.amount, 0);
  L({ party: 'customer', partyId: 'hostel', type: 'receipt', amount: Math.round(hostelPaid * 0.2), ts: today - 6 * DAY, ref: '', note: 'Part payment by UPI', method: 'UPI',
    proof: { text: 'Hostel warden UPI-la paadhi anuppinaanga', via: 'mic' } });

  return { pos, calls, ledger, seq: { po: n, call: 0, ledger: led, grn: n } };
}

// ── Lookups ─────────────────────────────────────────────────
/** Last rate paid for a product (from received purchase orders), optionally for one vendor. */
export function lastPaid(s, pid, vendorId = null) {
  let best = null;
  for (const po of s.pos) {
    if (po.status !== 'Received' || (vendorId && po.vendorId !== vendorId)) continue;
    const l = liveLines(po).find(x => x.productId === pid && x.rate);
    if (l && (!best || po.receivedTs > best.ts)) best = { rate: l.rate, ts: po.receivedTs, vendorId: po.vendorId, poId: po.id, qty: l.qty };
  }
  return best;
}

/** Usual order quantity for a product (average of past purchase orders). */
export function usualQty(s, pid) {
  const qs = s.pos.filter(p => p.status === 'Received').flatMap(p => liveLines(p).filter(l => l.productId === pid).map(l => l.qty));
  return qs.length ? round(qs.reduce((a, b) => a + b, 0) / qs.length, 2) : null;
}

/** Rate comparison across vendors for one product. */
export function rateTable(s, pid) {
  return s.suppliers.filter(v => (v.items || []).includes(pid) || lastPaid(s, pid, v.id))
    .map(v => ({ vendor: v, last: lastPaid(s, pid, v.id) }))
    .sort((a, b) => (a.last?.rate ?? Infinity) - (b.last?.rate ?? Infinity));
}

// ── Ledger ──────────────────────────────────────────────────
const SIGN = { purchase: 1, payment: -1, 'credit-note': -1, sale: 1, receipt: -1 };
export const entries = (s, party, id) => s.ledger.filter(e => e.party === party && e.partyId === id).sort((a, b) => a.ts - b.ts);

/** Balance, next due date and overdue amount (payments settle the oldest bills first). */
export function balanceInfo(s, party, id, now = Date.now()) {
  const list = entries(s, party, id);
  let credit = list.filter(e => SIGN[e.type] < 0).reduce((a, e) => a + e.amount, 0);
  const open = [];
  for (const e of list.filter(x => SIGN[x.type] > 0)) {
    const left = round(Math.max(0, e.amount - credit), 2);
    credit = Math.max(0, credit - e.amount);
    if (left > 0) open.push({ ...e, left });
  }
  const balance = round(open.reduce((a, e) => a + e.left, 0), 2);
  const overdue = round(open.filter(e => e.due && e.due < now).reduce((a, e) => a + e.left, 0), 2);
  const nextDue = open.filter(e => e.due).sort((a, b) => a.due - b.due)[0]?.due || null;
  return { balance, overdue, nextDue, open };
}

export function runningBalance(s, party, id) {
  let bal = 0;
  return entries(s, party, id).map(e => { bal = round(bal + SIGN[e.type] * e.amount, 2); return { ...e, balance: bal }; });
}
