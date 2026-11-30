// vendor-nlu.js — understanding shop ↔ vendor talk.
//
// Speech-to-text gives no commas, so numbers are attached to items by word order:
//   prefix  "50 kilo vengayam 25 kilo urulai"       (quantity before item)
//   postfix "vengayam 28 urulai 32"                 (value after item)
// A number is a quantity when a unit follows it, a rate when a rate word or a
// per-unit word is next to it ("rate 26", "26 rooba", "kilo 28"), and otherwise it
// is decided by who is speaking and what the line already has (vendors quote rates;
// for the shop the closer of usual quantity / last rate wins).
//
// Nothing here changes state: interpretTurn() returns what was heard and the engine
// decides what to ask, update and read back.

import { tag, tokens, resolveQty, normalize } from './parser.js';
import { LEX } from './lexicon.js';
import { round } from './utils.js';

const S = s => new Set(s.split(/\s+/));
export const V = {
  RATE: S('rate ratu vilai velai price rooba roopa rupa ruba rubai rupee rupees rs ரேட் விலை ரூபாய்'),
  CORRECT: S('dhaan thaan dhan than podhum pothum mattum only just தான் போதும் மட்டும்'),
  ADD: S('add innum inum extra kooda serthu serthuko serthukonga plus இன்னும்'),
  REMOVE: S('remove venam venaam vendam vendaam vendaa eduthudu eduthuru thookidu cancel delete drop வேண்டாம் வேணாம்'),
  NEG: S('illa illai not no இல்ல இல்லை'),
  ASK: S('tharuviya tharuveengala tharuvingala tharalama mudiyuma kudupiya kudupeengala can could'),
  REPORTED: S('sonnaru sonnar sonnanga sonninga sonnaanga said quoted told சொன்னாரு'),
  FINAL: S('final fix fixed last'),
  ARRIVED: S('vandhuchu vanthuchu vandhadhu vandhathu vandhurukku vanthirukku came arrived received delivered வந்துச்சு'),
  FULL: S('full fulla muzhusa ellam ellame complete'),
  DAMAGE: new Set([...LEX.COMPLAINT.quality, 'damage', 'damaged', 'leak', 'leaking', 'wet', 'nanaindhu', 'broken', 'அழுகி']),
};
const DAYS = { naalaikku: 1, nalaikku: 1, naalaiku: 1, nalaiku: 1, naalai: 1, tomorrow: 1, 'நாளைக்கு': 1, innaiku: 0, innaikku: 0, inniki: 0, indru: 0, today: 0, ippo: 0, naalanniku: 2, nalanniku: 2, naalanaikku: 2 };
const SLOTS = { kaalaila: 'morning', kaalai: 'morning', kalaila: 'morning', morning: 'morning', 'காலையில': 'morning', madhiyam: 'afternoon', mathiyam: 'afternoon', afternoon: 'afternoon', saayangalam: 'evening', sayangalam: 'evening', evening: 'evening', maalai: 'evening', raathiri: 'evening' };

// Numbers that speech recognition (and people) mix up.
export const CONFUSE = {
  ezhu: 70, ezhupathu: 7, anju: 50, aimbathu: 5, aaru: 60, arubathu: 6, naalu: 40, naarpathu: 4, narpathu: 4, moonu: 30, muppathu: 3,
  rendu: 20, irupathu: 2, ettu: 80, enbathu: 8, pathu: 100, nooru: 10,
  fifteen: 50, fifty: 15, thirteen: 30, thirty: 13, fourteen: 40, forty: 14, sixteen: 60, sixty: 16, seventeen: 70, seventy: 17,
  eighteen: 80, eighty: 18, nineteen: 90, ninety: 19,
};
const KU = S('ku kku ukku nu');

/** Which vendor is named ("Murugan Traders, …"); the longest alias wins. */
export function detectVendor(text, vendors) {
  const n = ` ${normalize(text)} `;
  let best = null;
  for (const v of vendors) {
    for (const a of v.aliases || [v.name.toLowerCase()]) {
      const al = normalize(a);
      if (al && n.includes(` ${al} `) && (!best || al.length > best.alias.length)) best = { id: v.id, alias: al };
    }
  }
  return best;
}

export function detectDelivery(text) {
  const toks = tokens(text);
  let day = null, slot = null;
  const words = [];
  for (const t of toks) {
    if (t in DAYS && day == null) { day = DAYS[t]; words.push(t); }
    if (t in SLOTS && !slot) { slot = SLOTS[t]; words.push(t); }
  }
  return day == null && !slot ? null : { offset: day ?? 1, slot: slot || 'morning', text: words.join(' ') };
}

// ── Events ──────────────────────────────────────────────────
function buildEvents(text, products) {
  const tags = tag(text, products);
  const ev = [];
  const used = new Set();
  const isRate = t => t && V.RATE.has(t.raw);
  for (let i = 0; i < tags.length; i++) {
    if (used.has(i)) continue;
    const t = tags[i];
    if (t.type === 'sep') { ev.push({ k: 'sep' }); continue; }
    if (t.type === 'num' || t.type === 'frac') {
      let v = t.value, raw = t.raw, j = i + 1, single = true;
      while (j < tags.length) {
        const n = tags[j];
        if (n.type === 'frac' && Number.isInteger(v)) { v += n.value; raw += ' ' + n.raw; j++; single = false; continue; }
        if (n.type === 'num' && Number.isInteger(v) && v >= 20 && v < 100 && v % 10 === 0 && n.value < 10) { v += n.value; raw += ' ' + n.raw; j++; single = false; continue; }
        if (n.type === 'num' && Number.isInteger(v) && v >= 100 && v % 100 === 0 && n.value < 100) { v += n.value; raw += ' ' + n.raw; j++; single = false; continue; }
        break;
      }
      const next = tags[j];
      let back = i - 1;
      while (back >= 0 && tags[back].type === 'stop' && KU.has(tags[back].raw)) back--;
      const prev = tags[back];
      const e = { k: 'bare', v: round(v, 3), raw, confuse: single && CONFUSE[t.raw] != null ? CONFUSE[t.raw] : null };
      if (isRate(next)) { e.k = 'rate'; used.add(j); j++; }
      else if (next && next.type === 'unit') { e.k = 'qty'; e.unit = next.unit; e.unitRaw = next.raw; used.add(j); j++; }
      else if (isRate(prev) || (prev && prev.type === 'unit' && !used.has(back))) { e.k = 'rate'; if (prev.type === 'unit') e.perUnit = prev.unit; }
      ev.push(e);
      for (let x = i + 1; x < j; x++) used.add(x);
      i = j - 1;
      continue;
    }
    if (t.type === 'product') { ev.push({ k: 'product', tag: t }); continue; }
    if (t.type === 'unit') { if (!tags.slice(i + 1).some(x => x.type === 'num')) ev.push({ k: 'unit', unit: t.unit }); continue; }
    const r = t.raw;
    if (V.NEG.has(r)) {
      // "32 illa, 34": "not 32 but 34", even across a pause.
      let j = i + 1;
      while (tags[j] && tags[j].type === 'sep') j++;
      const n = tags[j];
      const isNum = n && (n.type === 'num' || n.type === 'frac');
      if (isNum) for (let x = i + 1; x < j; x++) used.add(x);
      ev.push({ k: isNum ? 'neg' : 'remove', raw: r });
      continue;
    }
    if (V.REMOVE.has(r)) { ev.push({ k: 'remove', raw: r }); continue; }
    if (V.ADD.has(r)) { ev.push({ k: 'add' }); continue; }
    if (V.CORRECT.has(r)) { ev.push({ k: 'correct' }); continue; }
    if (V.ASK.has(r)) { ev.push({ k: 'ask' }); continue; }
    if (V.REPORTED.has(r)) { ev.push({ k: 'reported' }); continue; }
    if (V.FINAL.has(r)) { ev.push({ k: 'final' }); continue; }
    if (V.DAMAGE.has(r)) { ev.push({ k: 'damage' }); continue; }
    if (V.ARRIVED.has(r)) { ev.push({ k: 'arrived' }); continue; }
    if (V.FULL.has(r)) { ev.push({ k: 'full' }); continue; }
    if (t.type === 'word') {
      const last = ev[ev.length - 1];
      if (last && last.k === 'word') last.raw += ' ' + r; else ev.push({ k: 'word', raw: r });
    }
  }
  return ev;
}

const NUM = new Set(['qty', 'bare', 'rate']);

/** Attach every event to an item (product, or unknown words next to a number). */
function anchorEvents(ev) {
  const groups = [];
  const free = [];
  const segs = [[]];
  ev.forEach(e => (e.k === 'sep' ? segs.push([]) : segs[segs.length - 1].push(e)));
  let lastGroup = null, offset = 0;
  for (const seg of segs) {
    if (!seg.length) continue;
    offset += 1000;
    const isAnchor = (e, i) => e.k === 'product' ||
      (e.k === 'word' && (NUM.has(seg[i - 1]?.k) || NUM.has(seg[i + 1]?.k)));
    const anchors = seg.map((e, i) => (isAnchor(e, i) ? i : -1)).filter(i => i >= 0);
    const ignored = seg.filter((e, i) => e.k === 'word' && !anchors.includes(i)).map(e => e.raw);
    if (!anchors.length) {
      // "…vandhuchu, oru moota azhugi": a fragment after a pause belongs to the item just said.
      const rest = seg.filter(e => e.k !== 'word');
      if (lastGroup && rest.length) rest.forEach((e, i) => lastGroup.evs.push({ ...e, p: offset + i }));
      else free.push(...rest);
      groups.ignored = [...(groups.ignored || []), ...ignored];
      continue;
    }
    const firstNum = seg.findIndex(e => NUM.has(e.k));
    const prefix = firstNum >= 0 && firstNum < anchors[0];
    const bucket = new Map(anchors.map(a => [a, { anchor: seg[a], evs: [] }]));
    const prevA = p => [...anchors].reverse().find(a => a < p);
    const nextA = p => anchors.find(a => a > p);
    const hasQty = a => bucket.get(a).evs.some(e => e.k === 'qty' || e.asQty);
    // Pass 1: quantities with a unit.
    seg.forEach((e, p) => {
      if (e.k !== 'qty') return;
      const a = prefix ? (nextA(p) ?? prevA(p)) : (prevA(p) ?? nextA(p));
      bucket.get(a).evs.push({ ...e, p });
    });
    // Pass 2: everything else.
    seg.forEach((e, p) => {
      if (e.k === 'qty' || anchors.includes(p) || e.k === 'word') return;
      const pa = prevA(p), na = nextA(p);
      let a;
      if (e.k === 'bare' && prefix && na != null && !hasQty(na) && (pa == null || hasQty(pa) || !seg.slice(pa, p).some(x => NUM.has(x.k)))) {
        a = na; e = { ...e, asQty: true };
      } else if (e.k === 'remove') {
        a = pa == null ? na : na == null ? pa : (p - pa <= na - p ? pa : na);
      } else if (e.k === 'add') {
        a = na ?? pa;
      } else a = pa ?? na;
      bucket.get(a).evs.push({ ...e, p });
    });
    for (const a of anchors) { const b = bucket.get(a); b.evs.sort((x, y) => x.p - y.p); groups.push(b); lastGroup = b; }
    if (ignored.length) groups.ignored = [...(groups.ignored || []), ...ignored];
  }
  return { groups, free, ignored: groups.ignored || [] };
}

const logDist = (a, b) => Math.abs(Math.log(Math.max(a, 1e-6) / Math.max(b, 1e-6)));

/**
 * Interpret one turn of a vendor call.
 * ctx: { products, vendors, speaker:'Shop'|'Vendor', lineFor(pid) → existing PO line, ref(pid) → {rate, qty} }
 */
export function interpretTurn(text, ctx) {
  const { products, vendors = [], speaker = 'Shop' } = ctx;
  const lineFor = ctx.lineFor || (() => null);
  const ref = ctx.ref || (() => ({}));
  const vend = detectVendor(text, vendors);
  let body = normalize(text);
  if (vend) body = ` ${body} `.replace(` ${vend.alias} `, ' , ').trim();
  const ev = buildEvents(body, products);
  const { groups, free, ignored } = anchorEvents(ev);
  const toks = tokens(text);
  const has = set => toks.some(t => set.has(t));
  const ask = has(V.ASK) || /\?\s*$/.test(String(text).trim()) && /\d/.test(text);
  const reported = has(V.REPORTED);

  const items = [];
  for (const g of groups) {
    const a = g.anchor;
    const it = { raw: a.k === 'word' ? a.raw : a.tag.raw, qtyEvents: [], rateEvents: [], flags: new Set(), confuse: [] };
    if (a.k === 'word') { it.status = 'unknown'; it.conf = 0; }
    else if (a.tag.clarify) { it.status = 'clarify'; it.candidates = a.tag.ids; it.conf = a.tag.conf; }
    else { it.status = 'ok'; it.productId = a.tag.ids[0]; it.conf = a.tag.conf; }
    const p = it.productId ? products.find(x => x.id === it.productId) : null;
    const line = p ? lineFor(p.id) : null;
    const r = p ? ref(p.id) : {};
    let afterNeg = false, lastKind = null;
    for (const e of g.evs) {
      if (e.k === 'neg') { afterNeg = true; it.flags.add('neg'); continue; }
      if (e.k === 'qty' || e.asQty) { it.qtyEvents.push(e); lastKind = 'qty'; afterNeg = false; }
      else if (e.k === 'rate') { it.rateEvents.push(e); lastKind = 'rate'; afterNeg = false; }
      else if (e.k === 'bare') {
        // Decide: rate or quantity? ("32 illa, 34": the same kind as the value it replaces.)
        const haveQ = it.qtyEvents.length, haveR = it.rateEvents.length;
        let asRate;
        if (afterNeg && lastKind) asRate = lastKind === 'rate';
        else if (haveQ && !haveR) asRate = true;
        else if (haveR && !haveQ) asRate = false;
        else if (speaker === 'Staff') asRate = false;
        else if (speaker === 'Vendor' || ask || reported) asRate = true;
        else {
          const refRate = line?.rate ?? r.rate;
          const refQty = line?.qty ?? r.qty;
          if (refRate && refQty) asRate = logDist(e.v, refRate) < logDist(e.v, refQty);
          else if (refRate) asRate = e.v >= refRate * 0.5 && e.v <= refRate * 2;
          else asRate = false;
        }
        (asRate ? it.rateEvents : it.qtyEvents).push({ ...e, guessed: true });
        lastKind = asRate ? 'rate' : 'qty';
        afterNeg = false;
      } else it.flags.add(e.k);
      if (e.k === 'damage') {
        const lastQ = [...it.qtyEvents].reverse().find(q => !q.damaged);
        if (lastQ) lastQ.damaged = true; else it.damagedUnknown = true;
      }
    }
    // Last value wins ("32 illa, 34"); remember what it replaced.
    const qEvs = it.qtyEvents.filter(q => !q.damaged);
    const q = qEvs[qEvs.length - 1];
    if (q) {
      it.rawQty = q.v; it.rawUnit = q.unit || null;
      if (p) {
        const res = resolveQty(q.v, q.unit || p.unit, p);
        it.qty = res.qty;
        if (res.converted) it.unitNote = res.converted;
        if (res.mismatch) it.unitProblem = `${q.v} ${q.unitRaw || q.unit} for ${p.name} (sold in ${p.unit})`;
        if (!q.unit) it.unitAssumed = true;
        if (q.unit === 'g' && it.qty < 1 && (r.qty || 0) >= 5) it.gramCheck = { g: q.v, kg: q.v };
        if (!q.unit && p.unit === 'L' && p.packSize) it.litrePacket = q.v;
      } else it.qty = q.v;
      if (q.confuse != null) it.confuse.push({ field: 'qty', said: q.v, alt: q.confuse, raw: q.raw });
      if (qEvs.length > 1 && it.flags.has('neg')) it.replacedQty = qEvs[0].v;
      if (qEvs.length > 1 && !it.flags.has('neg') && !it.flags.has('correct')) it.splitQty = qEvs.map(x => x.v);
    }
    const dmg = it.qtyEvents.filter(x => x.damaged);
    if (dmg.length && p) it.damaged = dmg.reduce((acc, d) => acc + resolveQty(d.v, d.unit || p.unit, p).qty, 0);
    const rt = it.rateEvents[it.rateEvents.length - 1];
    if (rt) {
      it.rate = rt.v;
      if (rt.confuse != null) it.confuse.push({ field: 'rate', said: rt.v, alt: rt.confuse, raw: rt.raw });
      if (it.rateEvents.length > 1) it.replacedRate = it.rateEvents[0].v;
    }
    it.remove = it.flags.has('remove');
    it.add = it.flags.has('add');
    it.correct = it.flags.has('correct');
    it.full = it.flags.has('full') || (it.flags.has('arrived') && !q);
    if (it.status === 'unknown' && it.qty == null && it.rate == null) { ignored.push(it.raw); continue; }
    items.push(it);
  }

  // Merge an item said twice in one turn ("50 kilo vengayam … 20 kilo vengayam").
  const merged = [];
  for (const it of items) {
    const prev = it.productId && merged.find(x => x.productId === it.productId && !x.remove && !it.remove);
    if (prev && prev.qty != null && it.qty != null && !it.correct) {
      prev.dupParts = [...(prev.dupParts || [prev.qty]), it.qty];
      prev.qty = round(prev.qty + it.qty, 3);
      if (it.rate != null) prev.rate = it.rate;
    } else if (prev && it.rate != null && it.qty == null) prev.rate = it.rate;
    else merged.push(it);
  }

  // Numbers not tied to any item apply to the line being discussed.
  let freeRate = null, freeQty = null;
  for (const e of free) {
    if (e.k === 'rate' || (e.k === 'bare' && (speaker === 'Vendor' || ask || reported || toks.some(t => V.RATE.has(t))))) freeRate = { v: e.v, confuse: e.confuse, raw: e.raw };
    else if (e.k === 'qty') freeQty = { v: e.v, unit: e.unit, confuse: e.confuse, raw: e.raw };
    else if (e.k === 'bare') freeQty = freeQty || { v: e.v, unit: null, confuse: e.confuse, raw: e.raw, bare: true };
  }
  const freeFlags = new Set(free.map(e => e.k));

  const yes = toks.some(t => LEX.CONFIRM.has(t));
  const no = toks.some(t => LEX.CANCEL.has(t) || V.NEG.has(t));
  const nothing = !merged.length && !freeRate && !freeQty;
  return {
    vendorId: vend?.id || null,
    items: merged,
    freeRate, freeQty, freeFlags,
    delivery: detectDelivery(text),
    ask, reported,
    final: has(V.FINAL),
    yes: yes && nothing, no: no && nothing && !yes,
    confirm: nothing && (toks.includes('confirm') || toks.includes('confirmed') || (yes && !no)),
    ignored,
  };
}
