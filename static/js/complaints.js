// complaints.js — detect complaint intent and turn it into a structured record:
// {order_id, items, issue_type, issues[], severity, quote}

import { LEX } from './lexicon.js';
import { tag, normalize } from './parser.js';
import { DAY } from './utils.js';

const PHRASES = [
  [/\b(nalla|sari|sariya)\s+(illa|illai)\b/, 'quality'],
  [/\b(not|wasn'?t|isn'?t)\s+(fresh|good)\b/, 'quality'],
  [/\b(not|never)\s+(received|delivered|come|came)\b/, 'missing'],
  [/\b(didn'?t|did not)\s+(come|arrive)\b/, 'missing'],
];
const STRONG = /azhugi|alugi|rotten|kettu|spoil|expired|அழுகி|கெட்டு/;
const ORDER = ['quality', 'missing', 'wrong_item', 'late'];

function typeOf(word) {
  for (const [type, set] of Object.entries(LEX.COMPLAINT)) if (set.has(word)) return type;
  return null;
}

/** Returns {issues:[{issue_type, productIds}]} or null when there's no complaint. */
export function detectComplaint(text, products) {
  const norm = normalize(text);
  const lower = String(text).toLowerCase();
  const phraseHits = PHRASES.filter(([re]) => re.test(lower) || re.test(norm)).map(([, t]) => t);
  const tags = tag(text, products);
  const groups = [{ ids: [], types: [] }];
  let any = phraseHits.length > 0;

  for (const t of tags) {
    const g = groups[groups.length - 1];
    if (t.type === 'sep') { groups.push({ ids: [], types: [] }); continue; }
    const type = typeOf(t.raw);
    if (type) { g.types.push(type); any = true; continue; }
    if (t.type === 'product' && t.conf >= 0.8) {
      if (g.types.length) groups.push({ ids: [t.ids[0]], types: [] });
      else g.ids.push(t.ids[0]);
    }
  }
  if (!any) return null;

  // Groups without a type borrow the nearest one; groups without items join the previous.
  const real = groups.filter(g => g.ids.length || g.types.length);
  real.forEach((g, i) => {
    if (!g.types.length) g.types = (real[i + 1]?.types.length ? real[i + 1].types : real[i - 1]?.types) || phraseHits.slice(0, 1);
  });
  const issues = [];
  for (const g of real) {
    if (!g.types.length) continue;
    const type = ORDER.find(t => g.types.includes(t));
    const prev = issues[issues.length - 1];
    if (!g.ids.length && prev) continue;
    if (prev && prev.issue_type === type) prev.productIds.push(...g.ids);
    else issues.push({ issue_type: type, productIds: [...g.ids] });
  }
  if (!issues.length && phraseHits.length) issues.push({ issue_type: phraseHits[0], productIds: [] });
  return issues.length ? { issues, strong: STRONG.test(norm) } : null;
}

export function severityOf(issues, strong, recentCount) {
  const base = { quality: strong ? 3 : 2, missing: 3, wrong_item: 2, late: 1 };
  let s = Math.max(...issues.map(i => base[i.issue_type] || 1));
  if (issues.length > 1) s += 1;
  if (recentCount > 0) s += 1;
  return ['low', 'low', 'medium', 'high'][Math.min(3, s)];
}

/** Build the structured complaint record for the dashboard. */
export function buildComplaint(s, cid, text, detected, id) {
  const pids = [...new Set(detected.issues.flatMap(i => i.productIds))];
  const orders = s.orders.filter(o => o.customerId === cid).sort((a, b) => b.ts - a.ts);
  const order = orders.find(o => o.items.some(i => pids.includes(i.productId))) || orders[0] || null;
  const name = pid => s.products.find(p => p.id === pid)?.name || pid;
  const recent = s.complaints.filter(c => c.customerId === cid && Date.now() - c.ts < 30 * DAY).length;
  return {
    id,
    order_id: order ? order.id : null,
    customerId: cid,
    items: pids.map(name),
    issue_type: detected.issues[0].issue_type,
    issues: detected.issues.map(i => ({ issue_type: i.issue_type, items: i.productIds.map(name) })),
    severity: severityOf(detected.issues, detected.strong, recent),
    quote: text,
    status: 'Open',
    requested: null,
    ts: Date.now(),
  };
}
