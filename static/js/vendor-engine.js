// vendor-engine.js — Lalia on vendor calls.
//
// Every turn (Shop / Vendor / Staff) is transcribed into the call, interpreted, and
// applied to the vendor's draft purchase order one line at a time. Lalia asks when
// she is unsure (confusable numbers, odd units, rates far from last time, unknown
// words), never guesses, and reads the order back. "Seri, confirm" locks a version;
// any later change makes a new version. Deliveries are checked line by line against
// the PO and the vendor's bill before stock, cost and payables change.

import * as store from './store.js';
import { interpretTurn, detectVendor, V } from './vendor-nlu.js';
import { amountWords, qtyWords, numberWords, parseAmount } from './amounts.js';
import { pname } from './i18n.js';
import { lastPaid, usualQty, poTotal, liveLines, lineTotal, poNo, snapshot, OPEN_PO } from './purchasing.js';
import { updateProduct } from './engine.js';
import { tokens, normalize } from './parser.js';
import { LEX } from './lexicon.js';
import { uid, round, rupee, fmtQty, startOfToday, DAY } from './utils.js';

const S = () => store.get();
const prod = id => S().products.find(p => p.id === id);
export const vendorOf = id => S().suppliers.find(v => v.id === id);
export const getPO = id => S().pos.find(p => p.id === id);
const lang = () => S().settings.lang;
const logDist = (a, b) => Math.abs(Math.log(Math.max(a, 1e-6) / Math.max(b, 1e-6)));
const nameOf = (l, L = 'en') => (l.productId ? pname(prod(l.productId), L) : `“${l.raw}”`);

// ── Lookups ─────────────────────────────────────────────────
export function currentPO(vendorId) {
  return S().pos.filter(p => p.vendorId === vendorId && OPEN_PO.includes(p.status)).sort((a, b) => b.createdTs - a.createdTs)[0] || null;
}
export function currentCall(vendorId) {
  return S().calls.filter(c => c.vendorId === vendorId && !c.ended).sort((a, b) => b.ts - a.ts)[0] || null;
}
export const openQuestions = call => (call ? call.turns.filter(t => t.actions && !t.done) : []);

function newCall(s, vendorId) {
  s.seq.call = (s.seq.call || 0) + 1;
  const c = { id: 'CL-' + s.seq.call, vendorId, ts: Date.now(), turns: [], poId: null, ended: false };
  s.calls.push(c);
  return c;
}

function newPO(s, vendorId, callId) {
  s.seq.po = (s.seq.po || 0) + 1;
  const now = Date.now();
  const po = {
    id: poNo(s.seq.po), vendorId, status: 'Draft', version: 0, versions: [], lines: [], callIds: [callId],
    delivery: null, log: [], messages: [], ack: { status: 'none' }, grn: null, createdTs: now, updatedTs: now,
  };
  s.pos.push(po);
  return po;
}

function pushTurn(call, t) {
  const turn = { id: uid('vt'), ts: Date.now(), ...t };
  call.turns.push(turn);
  return turn;
}

// ── Spoken text ─────────────────────────────────────────────
const DAYW = { en: ['today', 'tomorrow', 'day after tomorrow'], tanglish: ['innaiku', 'naalaikku', 'naalanniku'], ta: ['இன்று', 'நாளை', 'நாளை மறுநாள்'] };
const SLOTW = {
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
  tanglish: { morning: 'kaalaila', afternoon: 'madhiyam', evening: 'saayangalam' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' },
};
export function deliveryText(d, L = 'en') {
  if (!d) return '';
  const lw = DAYW[L] || DAYW.en;
  const diff = Math.round((new Date(d.date + 'T12:00:00').getTime() - new Date().setHours(12, 0, 0, 0)) / DAY);
  const day = diff >= 0 && diff <= 2 ? lw[diff] : new Date(d.date + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return `${day} ${(SLOTW[L] || SLOTW.en)[d.slot] || ''}`.trim();
}
const isoDay = off => { const t = new Date(new Date().setHours(12, 0, 0, 0) + off * DAY); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };

const lineDisplay = l => `${nameOf(l)} ${l.qty != null ? fmtQty(l.qty, l.unit) : '(qty?)'}${l.rate != null ? ` × ${rupee(l.rate)} = ${rupee(lineTotal(l))}` : ' (rate?)'}`;

function lineSay(l, L) {
  const p = prod(l.productId);
  const name = p ? (L === 'en' ? pname(p, 'en').toLowerCase() : pname(p, L)) : l.raw;
  const q = l.qty != null ? qtyWords(l.qty, l.unit, L) : '';
  if (l.rate == null) return `${name} ${q}`;
  const unitTg = { kg: 'kilo', L: 'litre', packet: 'packet', nos: 'onnu', dozen: 'dozen', bunch: 'kattu' }[l.unit] || l.unit;
  const per = { en: `at ${amountWords(l.rate, 'en')}`, tanglish: `${unitTg}-ku ${amountWords(l.rate, 'tanglish')}`, ta: `ஒன்றுக்கு ${amountWords(l.rate, 'ta')}` }[L] || '';
  return `${name} ${q}, ${per}, ${amountWords(lineTotal(l), L)}`;
}

const TOTAL = { en: 'Total', tanglish: 'Mothham', ta: 'மொத்தம்' };
const DELIV = { en: 'Delivery', tanglish: 'Delivery', ta: 'டெலிவரி' };
const CORRECT_Q = { en: 'Correct?', tanglish: 'Sariya?', ta: 'சரியா?' };

function readBackText(po, changes) {
  const lines = liveLines(po);
  const head = changes.length ? `Updated: ${changes.join('; ')}. ` : '';
  const body = lines.map(lineDisplay).join('. ');
  const d = po.delivery ? ` Delivery ${deliveryText(po.delivery, 'en')}.` : '';
  return `${head}${body}. Total ${rupee(poTotal(po))}.${d} Correct?`;
}
function readBackSay(po, L) {
  const lines = liveLines(po).map(l => lineSay(l, L)).join('. ');
  const d = po.delivery ? ` ${DELIV[L]} ${deliveryText(po.delivery, L)}.` : '';
  return `${lines}. ${TOTAL[L]} ${amountWords(poTotal(po), L)}.${d} ${CORRECT_Q[L]}`;
}

function lalia(call, text, opts = {}) {
  const L = lang();
  return pushTurn(call, { speaker: 'Lalia', text, say: opts.say ? opts.say(L) : text, sayAlt: opts.say && L === 'ta' ? opts.say('tanglish') : null, lang: opts.say ? L : 'en', spoken: false, ...opts.extra });
}

function ask(call, po, text, actions, q, sayFn) {
  return lalia(call, text, { say: sayFn, extra: { actions, q: { poId: po.id, ...q }, yes: q.yes, no: q.no } });
}

// Strictly increasing change stamps: "the item being discussed" is the line changed
// last, which must not depend on the clock moving between two changes.
let lastStamp = 0;
const stamp = () => (lastStamp = Math.max(Date.now(), lastStamp + 1));
// ── Lines ───────────────────────────────────────────────────
function findLine(po, pid) { return po.lines.find(l => l.productId === pid && !l.removed); }

function addLine(po, f) {
  const p = f.productId ? prod(f.productId) : null;
  const l = { lid: uid('pl'), productId: f.productId || null, raw: f.raw, qty: f.qty ?? null, unit: p ? p.unit : (f.unit || ''), rate: f.rate ?? null,
    conf: f.conf ?? 1, status: f.status || 'ok', candidates: f.candidates || null, notes: [], checks: [], ladder: [], changedTs: stamp(), addedTs: Date.now() };
  po.lines.push(l);
  return l;
}

function log(po, by, via, l, field, from, to, text) {
  po.log.push({ ts: Date.now(), by, via, lid: l?.lid, item: l ? nameOf(l) : '', field, from, to, text });
  if (l) l.changedTs = stamp();
  po.updatedTs = Date.now();
}

function setRate(po, l, rate, { by, via, kind = 'quote', text }) {
  l.ladder.push({ rate, by, kind, ts: Date.now() });
  if (kind === 'ask') { l.ask = rate; l.changedTs = stamp(); return null; }
  if (l.rate === rate) return null;
  const from = l.rate;
  l.rate = rate;
  delete l.ask;
  log(po, by, via, l, 'rate', from, rate, text);
  return from == null ? `${nameOf(l)} ${rupee(rate)}` : `${nameOf(l)} rate ${rupee(from)} → ${rupee(rate)}`;
}

function setQty(po, l, qty, { by, via, text }) {
  if (l.qty === qty) return null;
  const from = l.qty;
  l.qty = qty;
  log(po, by, via, l, 'qty', from, qty, text);
  return from == null ? `${nameOf(l)} ${fmtQty(qty, l.unit)}` : `${nameOf(l)} ${fmtQty(from, l.unit)} → ${fmtQty(qty, l.unit)}`;
}

/** Confidence colour: green (sure), amber (check), red (unclear). */
export function levelOf(l, call) {
  const open = openQuestions(call).filter(t => t.q?.lid === l.lid);
  if (l.status !== 'ok' || open.some(t => t.q.severity === 'red')) return 'unclear';
  if (open.length || l.checks.length || l.rate == null || l.qty == null || l.conf < 0.97 || l.dispute) return 'check';
  return 'sure';
}

const optWord = (raw, v) => (/^\d/.test(raw) ? String(v)
  : /^(fif|thir|four|six|seven|eigh|nine)/.test(raw) ? numberWords(v, 'en') : `${numberWords(v, 'tanglish')} (${v})`);

// ── A turn on the call ──────────────────────────────────────
/** Shop or vendor speaks (mic, typed or demo). */
export function turn(vendorId, speaker, text, meta = {}) {
  text = String(text || '').trim();
  if (!text) return null;
  let tid = null;
  store.update(s => {
    // "Murugan Traders, …" switches the desk to that vendor.
    const named = detectVendor(text, s.suppliers);
    if (named && named.id !== vendorId && speaker === 'Shop') { vendorId = named.id; s.settings.vendorId = vendorId; }
    const call = currentCall(vendorId) || newCall(s, vendorId);
    const t = pushTurn(call, {
      speaker, text, via: meta.via || 'text', duration: meta.duration || Math.max(1, Math.round(text.split(/\s+/).length * 0.5)),
      stt: meta.provider || null, confidence: meta.confidence ?? null, unclear: meta.unclear?.length ? meta.unclear : null,
    });
    tid = t.id;
    respond(s, call, t, speaker, text, meta.via || 'text');
    // Noisy line (market, traffic): keep what was understood, ask again only for the unclear words.
    for (const part of (meta.unclear || []).slice(0, 2)) {
      const q = part.replace(/[.,!?]+$/, '');
      lalia(call, `The audio was unclear here: “${q}”. Please say only that part again.`,
        { say: L => ({ en: `Please say only this part again: ${q}.`, tanglish: `Indha part mattum thirumba sollunga: ${q}.`, ta: `இந்தப் பகுதியை மட்டும் மீண்டும் சொல்லுங்கள்: ${q}.` }[L]) });
    }
  });
  return tid;
}

function respond(s, call, t, speaker, text, via) {
  const vendorId = call.vendorId;
  const callPO = call.poId && getPO(call.poId);
  let po = (callPO && OPEN_PO.includes(callPO.status) ? callPO : null) || currentPO(vendorId);
  const r = interpretTurn(text, {
    products: s.products, vendors: s.suppliers, speaker,
    lineFor: pid => (po ? findLine(po, pid) : null),
    ref: pid => ({ rate: (lastPaid(s, pid, vendorId) || lastPaid(s, pid))?.rate, qty: usualQty(s, pid) }),
  });
  if (r.ignored.length) t.ignored = r.ignored;
  const open = openQuestions(call);

  // A yes/no answers the newest open question.
  if ((r.yes || r.no) && open.length) {
    const q = open[open.length - 1];
    const cmd = r.yes ? q.yes : q.no;
    if (cmd) { q.done = true; q.chosen = cmd; return answer(s, call, q, cmd, speaker, via); }
  }
  // Vendor agrees to the shop's counter-offer.
  if (speaker === 'Vendor' && r.yes && po) {
    const asked = liveLines(po).filter(l => l.ask != null);
    if (asked.length) {
      const ch = asked.map(l => setRate(po, l, l.ask, { by: 'Vendor', via, kind: 'agreed', text })).filter(Boolean);
      return afterChange(s, call, po, ch, [], text);
    }
  }
  if (r.confirm && speaker === 'Shop') return confirmPO(s, call, po, via);
  if (r.confirm && speaker === 'Vendor') {
    if (po && ['Confirmed', 'Revising'].includes(po.status)) return ackPO(s, po, text, via, call);
    return null;
  }
  if (!r.items.length && !r.freeRate && !r.freeQty && !r.delivery) {
    if (speaker === 'Shop' && r.ignored.length) lalia(call, `Sorry, I didn't catch “${r.ignored.join(' ')}”. Please say the item and amount again.`);
    return null;
  }

  // Changes go into a draft: a new PO, or a new version of a confirmed one.
  if (!po) { po = newPO(s, vendorId, call.id); }
  if (!po.callIds.includes(call.id)) po.callIds.push(call.id);
  call.poId = po.id;
  const wasLocked = ['Confirmed', 'Acknowledged', 'Disputed'].includes(po.status);
  if (wasLocked) {
    po.status = 'Revising';
    po.reviseReason = `${speaker} on call: “${text}”`;
  }
  po.lastTurnTs = stamp();

  const changes = [];
  const questions = [];
  const Q = (txt, actions, q, sayFn) => questions.push(() => ask(call, po, txt, actions, q, sayFn));
  const by = speaker;
  const rateKind = speaker === 'Vendor' ? (r.final ? 'final' : 'quote') : r.ask ? 'ask' : r.reported ? 'quote' : 'agreed';
  const rateBy = speaker === 'Shop' && r.reported ? 'Vendor (via Shop)' : by;

  for (const it of r.items) {
    if (it.status === 'unknown') {
      const l = addLine(po, { raw: it.raw, qty: it.qty, unit: it.rawUnit || '', rate: it.rate, status: 'unknown', conf: 0 });
      log(po, by, via, l, 'added', null, it.raw, text);
      Q(`Couldn't catch “${it.raw}”${it.qty != null ? ` (${it.qty}${it.rawUnit ? ' ' + it.rawUnit : ''})` : ''}. Please say only that part again.`,
        [{ label: 'Remove this line', cmd: `rm:${l.lid}` }], { lid: l.lid, severity: 'red', no: `rm:${l.lid}` },
        L => ({ en: `Please repeat only this part: ${it.raw}.`, tanglish: `Indha part mattum thirumba sollunga: ${it.raw}.`, ta: `இந்தப் பகுதியை மட்டும் மீண்டும் சொல்லுங்கள்: ${it.raw}.` }[L]));
      continue;
    }
    if (it.status === 'clarify') {
      const l = addLine(po, { raw: it.raw, qty: it.rawQty, rate: it.rate, status: 'clarify', candidates: it.candidates, conf: it.conf });
      l.rawUnit = it.rawUnit;
      const c = it.candidates.map(prod).filter(Boolean);
      Q(`“${it.raw}”: did you mean ${c.map(p => `${p.synonyms[0]} (${pname(p, 'en')})`).join(' or ')}?`,
        [...c.map(p => ({ label: `${pname(p, 'en')}`, cmd: `pick:${l.lid}:${p.id}`, tone: 'primary' })), { label: 'Neither', cmd: `rm:${l.lid}` }],
        { lid: l.lid, severity: 'red', no: `rm:${l.lid}`, yes: c.length === 1 ? `pick:${l.lid}:${c[0].id}` : null });
      continue;
    }
    const p = prod(it.productId);
    let l = findLine(po, p.id);
    if (it.remove) {
      if (l) { l.removed = true; log(po, by, via, l, 'removed', fmtQty(l.qty, l.unit), null, text); changes.push(`${pname(p, 'en')} removed`); }
      continue;
    }
    if (!l) {
      l = addLine(po, { productId: p.id, raw: it.raw, qty: it.qty ?? null, conf: it.conf });
      log(po, by, via, l, 'added', null, it.qty != null ? fmtQty(it.qty, p.unit) : '', text);
      changes.push(`${pname(p, 'en')}${it.qty != null ? ' ' + fmtQty(it.qty, p.unit) : ''} added`);
      if (it.rate != null) { setRate(po, l, it.rate, { by: rateBy, via, kind: rateKind, text }); }
      if (it.qty == null) l.checks.push('Quantity not said');
    } else {
      if (it.qty != null) {
        if (it.add && l.qty != null) {
          const from = l.qty, to = round(l.qty + it.qty, 3);
          changes.push(setQty(po, l, to, { by, via, text }));
          Q(`${pname(p, 'en')} was already ${fmtQty(from, p.unit)}. Merge to ${fmtQty(to, p.unit)}?`,
            [{ label: `Yes, ${fmtQty(to, p.unit)}`, cmd: `ok:${l.lid}`, tone: 'primary' }, { label: `Keep ${fmtQty(from, p.unit)}`, cmd: `qty:${l.lid}:${from}` }, { label: `Only ${fmtQty(it.qty, p.unit)}`, cmd: `qty:${l.lid}:${it.qty}` }],
            { lid: l.lid, severity: 'amber', yes: `ok:${l.lid}`, no: `qty:${l.lid}:${from}` });
        } else {
          const c = setQty(po, l, it.qty, { by, via, text });
          if (c) changes.push(c);
        }
      }
      if (it.rate != null) {
        const c = setRate(po, l, it.rate, { by: rateBy, via, kind: rateKind, text });
        if (c) changes.push(c);
        else if (rateKind === 'ask') changes.push(`asked ${pname(p, 'en')} at ${rupee(it.rate)}`);
      }
      l.conf = Math.max(l.conf, it.conf);
    }
    if (it.conf < 0.97 && !l.checks.includes('heard')) l.notes.push(`Heard “${it.raw}” → ${pname(p, 'en')} (${Math.round(it.conf * 100)}%)`);

    // Unit checks
    if (it.unitNote) {
      l.notes.push(it.unitNote);
      Q(`${pname(p, 'en')}: ${it.unitNote} (1 ${it.rawUnit} = ${it.rawUnit === 'sack' ? p.sackQty : p.boxQty} ${p.unit}). Correct?`,
        [{ label: `Yes, ${fmtQty(l.qty, p.unit)}`, cmd: `ok:${l.lid}`, tone: 'primary' }, { label: `${it.rawQty} ${p.unit}`, cmd: `qty:${l.lid}:${it.rawQty}` }],
        { lid: l.lid, severity: 'amber', yes: `ok:${l.lid}`, no: `qty:${l.lid}:${it.rawQty}` });
    }
    if (it.gramCheck) {
      Q(`${pname(p, 'en')}: ${it.rawQty} grams or ${it.rawQty} kilos?`,
        [{ label: `${it.rawQty} g`, cmd: `ok:${l.lid}` }, { label: `${it.rawQty} kg`, cmd: `qty:${l.lid}:${it.rawQty}`, tone: 'primary' }],
        { lid: l.lid, severity: 'amber' });
    }
    if (it.litrePacket != null) {
      const packs = it.litrePacket;
      Q(`${pname(p, 'en')}: ${packs} litres or ${packs} packets (= ${fmtQty(packs * p.packSize, 'L')})?`,
        [{ label: `${packs} L`, cmd: `ok:${l.lid}`, tone: 'primary' }, { label: `${packs} packets`, cmd: `qty:${l.lid}:${round(packs * p.packSize, 3)}` }],
        { lid: l.lid, severity: 'amber' });
    }
    if (it.unitProblem) {
      Q(`Heard ${it.unitProblem}. Which quantity?`,
        [{ label: `${it.rawQty} ${p.unit}`, cmd: `qty:${l.lid}:${it.rawQty}`, tone: 'primary' }, { label: 'Say again', cmd: `noop:${l.lid}` }],
        { lid: l.lid, severity: 'red' });
    } else if (it.unitAssumed && it.qty != null && !it.litrePacket) {
      l.checks = [...new Set([...l.checks, `Unit not said: took ${p.unit}`])];
    }
    // Confusable numbers ("ezhu" 7 vs "ezhupathu" 70)
    for (const c of it.confuse) {
      const refV = c.field === 'qty' ? usualQty(s, p.id) : (lastPaid(s, p.id, vendorId) || lastPaid(s, p.id))?.rate;
      if (!refV || logDist(c.alt, refV) >= logDist(c.said, refV)) continue;
      const fmt = v => (c.field === 'qty' ? fmtQty(v, p.unit) : rupee(v));
      const cmdFor = v => (c.field === 'qty' ? `qty:${l.lid}:${v}` : `rate:${l.lid}:${v}`);
      Q(`${pname(p, 'en')}: ${optWord(c.raw, c.alt)} or ${optWord(c.raw, c.said)}? (${c.field === 'qty' ? 'usual' : 'last rate'} ${fmt(round(refV, 2))})`,
        [{ label: fmt(c.alt), cmd: cmdFor(c.alt), tone: 'primary' }, { label: fmt(c.said), cmd: cmdFor(c.said) }],
        { lid: l.lid, severity: 'red' },
        L => ({ en: `${pname(p, 'en')}: ${c.alt} or ${c.said}?`, tanglish: `${pname(p, 'tanglish')}: ${numberWords(c.alt, 'tanglish')}-a, ${numberWords(c.said, 'tanglish')}-a?`, ta: `${pname(p, 'ta')}: ${numberWords(c.alt, 'ta')}-ஆ, ${numberWords(c.said, 'ta')}-ஆ?` }[L]));
    }
    // Duplicate in one call
    if (it.dupParts) {
      Q(`${pname(p, 'en')} was said twice (${it.dupParts.map(x => fmtQty(x, p.unit)).join(' + ')}). Merged to ${fmtQty(l.qty, p.unit)}. Correct?`,
        [{ label: `Yes, ${fmtQty(l.qty, p.unit)}`, cmd: `ok:${l.lid}`, tone: 'primary' }, ...it.dupParts.map(x => ({ label: `Only ${fmtQty(x, p.unit)}`, cmd: `qty:${l.lid}:${x}` }))],
        { lid: l.lid, severity: 'amber', yes: `ok:${l.lid}` });
    }
  }

  // Numbers on their own ("rate 26 nu sonnaru", "40 kilo dhaan", "26 final") go to the line being discussed.
  if (r.freeRate || r.freeQty) {
    const recent = po.lines.filter(l => !l.removed && l.status === 'ok').sort((a, b) => b.changedTs - a.changedTs);
    const target = recent.length === 1 ? recent[0] : recent.find(l => l.lid === po.lastLid) || recent[0];
    if (!target) {
      lalia(call, `Which item is ${r.freeRate ? rupee(r.freeRate.v) : r.freeQty.v + (r.freeQty.unit ? ' ' + r.freeQty.unit : '')} for? Please say the item name too.`);
    } else {
      if (r.freeRate) {
        const c = setRate(po, target, r.freeRate.v, { by: rateBy, via, kind: rateKind, text });
        changes.push(c || (rateKind === 'ask' ? `asked ${nameOf(target)} at ${rupee(r.freeRate.v)}` : null));
      }
      if (r.freeQty && (r.freeQty.unit || r.freeFlags.has('correct'))) {
        const p = prod(target.productId);
        const q = r.freeQty.unit === 'g' ? r.freeQty.v / 1000 : r.freeQty.unit === 'sack' && p.sackQty ? r.freeQty.v * p.sackQty : r.freeQty.v;
        changes.push(setQty(po, target, q, { by, via, text }));
      }
      if (recent.length > 1 && target.lid !== recent[0].lid) target.notes.push('Applied to the item being discussed');
    }
  }

  if (r.delivery) {
    const d = { ...r.delivery, date: isoDay(r.delivery.offset), setTs: Date.now() };
    const from = po.delivery ? deliveryText(po.delivery) : null;
    po.delivery = d;
    log(po, by, via, null, 'delivery', from, deliveryText(d), text);
    changes.push(`delivery ${deliveryText(d)}`);
  }
  const touched = po.lines.filter(l => l.changedTs >= po.lastTurnTs).sort((a, b) => b.changedTs - a.changedTs)[0];
  if (touched) po.lastLid = touched.lid;

  // Sanity checks against history (only for values that changed now).
  for (const l of liveLines(po).filter(x => x.status === 'ok' && x.changedTs >= po.lastTurnTs)) {
    const p = prod(l.productId);
    const lp = lastPaid(s, p.id, vendorId) || lastPaid(s, p.id);
    if (l.rate != null && lp && l.okRate !== l.rate && (l.rate > lp.rate * 1.2 || l.rate < lp.rate * 0.6)) {
      const pct = Math.round((l.rate / lp.rate - 1) * 100);
      Q(`${pname(p, 'en')} rate ${rupee(l.rate)}, last time ${rupee(lp.rate)} (${pct > 0 ? '+' : ''}${pct}%). Correct?`,
        [{ label: `Yes, ${rupee(l.rate)}`, cmd: `okrate:${l.lid}`, tone: 'primary' }, { label: `Keep ${rupee(lp.rate)}`, cmd: `rate:${l.lid}:${lp.rate}` }, { label: 'Say again', cmd: `noop:${l.lid}` }],
        { lid: l.lid, severity: 'amber', yes: `okrate:${l.lid}`, no: `noop:${l.lid}` },
        L => ({ en: `${pname(p, 'en')} rate ${amountWords(l.rate, 'en')}. Last time ${amountWords(lp.rate, 'en')}. Correct?`,
          tanglish: `${pname(p, 'tanglish')} rate ${amountWords(l.rate, 'tanglish')}. Pona thadava ${amountWords(lp.rate, 'tanglish')}. Sariya?`,
          ta: `${pname(p, 'ta')} விலை ${amountWords(l.rate, 'ta')}. கடந்த முறை ${amountWords(lp.rate, 'ta')}. சரியா?` }[L]));
    }
    const uq = usualQty(s, p.id);
    if (l.qty != null && uq && l.okQty !== l.qty && l.qty >= uq * 10) {
      Q(`${pname(p, 'en')} ${fmtQty(l.qty, l.unit)} is ${Math.round(l.qty / uq)}× your usual ${fmtQty(uq, l.unit)}. Correct?`,
        [{ label: `Yes, ${fmtQty(l.qty, l.unit)}`, cmd: `okqty:${l.lid}`, tone: 'primary' }, { label: `${fmtQty(uq, l.unit)}`, cmd: `qty:${l.lid}:${uq}` }],
        { lid: l.lid, severity: 'amber', yes: `okqty:${l.lid}` });
    }
  }
  afterChange(s, call, po, changes.filter(Boolean), questions, text, wasLocked);
}

/** Questions first; otherwise read the draft back. */
function afterChange(s, call, po, changes, questions, text, wasLocked = false) {
  if (wasLocked) {
    lalia(call, `${po.id} v${po.version} was already confirmed. These changes start version ${po.version + 1}; say “confirm” to send v${po.version + 1} to ${vendorOf(po.vendorId).name}.`);
  }
  if (questions.length) {
    if (changes.length) lalia(call, `Noted: ${changes.join('; ')}.`);
    questions.forEach(q => q());
    return;
  }
  if (!changes.length) return;
  readBack(call, po, changes);
}

export function readBack(call, po, changes = []) {
  const lines = liveLines(po);
  if (!lines.length) return lalia(call, 'The order is empty now.');
  const missing = lines.filter(l => l.rate == null || l.qty == null);
  if (missing.length) {
    const txt = `Noted: ${lines.map(l => `${nameOf(l)} ${l.qty != null ? fmtQty(l.qty, l.unit) : ''}`.trim()).join(', ')}. ${missing.some(l => l.rate == null) ? `Rate pending for ${missing.filter(l => l.rate == null).map(l => nameOf(l)).join(', ')}.` : 'Quantity pending.'}`;
    return lalia(call, txt, { say: L => ({ en: txt, tanglish: `Note pannitten: ${lines.map(l => `${l.productId ? pname(prod(l.productId), 'tanglish') : l.raw} ${l.qty != null ? qtyWords(l.qty, l.unit, 'tanglish') : ''}`).join(', ')}. Rate innum varala.`, ta: `குறித்துக்கொண்டேன். விலை இன்னும் வரவில்லை.` }[L]) });
  }
  return lalia(call, readBackText(po, changes), { say: L => readBackSay(po, L), extra: { readback: true, poId: po.id } });
}

// ── Buttons and yes/no answers ──────────────────────────────
export function command(callId, turnId, cmd) {
  store.update(s => {
    const call = s.calls.find(c => c.id === callId);
    if (!call) return;
    const q = turnId ? call.turns.find(t => t.id === turnId) : null;
    if (q && q.done) return;
    if (q) { q.done = true; q.chosen = cmd; }
    const label = q?.actions?.find(a => a.cmd === cmd)?.label;
    if (label) pushTurn(call, { speaker: 'Shop', text: label, via: 'tap' });
    if (q) answer(s, call, q, cmd, 'Shop', 'tap');
    else if (cmd === 'confirm') confirmPO(s, call, call.poId && getPO(call.poId) || currentPO(call.vendorId), 'tap');
    else if (cmd === 'readback') { const po = call.poId && getPO(call.poId) || currentPO(call.vendorId); if (po) readBack(call, po); }
  });
}

function answer(s, call, q, cmd, by, via) {
  const po = getPO(q.q?.poId) || getPO(call.poId) || currentPO(call.vendorId);
  if (!po) return;
  const [op, lid, val] = cmd.split(':');
  const l = po.lines.find(x => x.lid === lid);
  const ch = [];
  switch (op) {
    case 'ok': if (l) { l.checks = []; l.okQty = l.qty; } break;
    case 'okrate': if (l) { l.okRate = l.rate; log(po, by, via, l, 'rate-checked', l.rate, l.rate, 'Confirmed unusual rate'); } break;
    case 'okqty': if (l) l.okQty = l.qty; break;
    case 'qty': if (l) { ch.push(setQty(po, l, Number(val), { by, via, text: 'answer' })); l.checks = []; l.okQty = Number(val); } break;
    case 'rate': if (l) { ch.push(setRate(po, l, Number(val), { by, via, kind: 'agreed', text: 'answer' })); l.okRate = Number(val); } break;
    case 'pick': if (l) {
      const p = prod(val);
      Object.assign(l, { productId: p.id, unit: p.unit, status: 'ok', candidates: null, conf: 1 });
      if (l.rawUnit && l.qty != null && l.rawUnit !== p.unit) l.qty = l.rawUnit === 'g' ? l.qty / 1000 : l.qty;
      log(po, by, via, l, 'item', l.raw, pname(p, 'en'), 'answer');
      ch.push(`“${l.raw}” is ${pname(p, 'en')}`);
    } break;
    case 'rm': if (l) { l.removed = true; log(po, by, via, l, 'removed', l.raw, null, 'answer'); ch.push(`${nameOf(l)} removed`); } break;
    case 'dispute-accept': return resolveDispute(s, po, lid, true, call);
    case 'dispute-keep': return resolveDispute(s, po, lid, false, call);
    case 'noop': lalia(call, 'Okay, please say it again.'); return;
    default: break;
  }
  if (openQuestions(call).length) return;
  readBack(call, po, ch.filter(Boolean));
}

// ── Confirm / lock a version ────────────────────────────────
function blockers(po, call) {
  const out = [];
  const lines = liveLines(po);
  if (!lines.length) out.push('the order has no items');
  lines.filter(l => l.status !== 'ok').forEach(l => out.push(`“${l.raw}” is unclear`));
  lines.filter(l => l.status === 'ok' && l.rate == null).forEach(l => out.push(`${nameOf(l)} has no rate`));
  lines.filter(l => l.status === 'ok' && l.qty == null).forEach(l => out.push(`${nameOf(l)} has no quantity`));
  lines.filter(l => l.dispute).forEach(l => out.push(`${nameOf(l)} is disputed by the vendor`));
  if (openQuestions(call).length) out.push(`${openQuestions(call).length} question(s) are still open`);
  return out;
}

function confirmPO(s, call, po, via) {
  if (!po || !OPEN_PO.includes(po.status)) { lalia(call, 'There is no draft order to confirm.'); return; }
  if (['Confirmed', 'Acknowledged'].includes(po.status)) { lalia(call, `${po.id} v${po.version} is already confirmed.`); return; }
  const b = blockers(po, call);
  if (b.length) {
    lalia(call, `Can't confirm yet: ${b.join('; ')}.`, { say: L => ({ en: `Can't confirm yet. ${b.join('. ')}.`, tanglish: `Innum confirm panna mudiyadhu. ${b.join('. ')}.`, ta: `இன்னும் உறுதி செய்ய முடியாது.` }[L]) });
    return;
  }
  lockVersion(s, po, po.reviseReason || 'Original order', 'Shop', via);
  call.poId = po.id;
  const v = vendorOf(po.vendorId);
  lalia(call, `Locked ${po.id} v${po.version} · ${rupee(poTotal(po))}. Confirmation sent to ${v.name} (text + Tamil voice). Purchase order PDF is ready.`,
    { say: L => ({ en: `Order locked. Total ${amountWords(poTotal(po), 'en')}. Confirmation sent to ${v.name}.`, tanglish: `Order lock aayiduchu. Mothham ${amountWords(poTotal(po), 'tanglish')}. ${v.name}-ku confirmation anuppitten.`, ta: `ஆர்டர் உறுதி செய்யப்பட்டது. மொத்தம் ${amountWords(poTotal(po), 'ta')}. ${v.ta || v.name}-க்கு உறுதிப்படுத்தல் அனுப்பப்பட்டது.` }[L]),
      extra: { actions: [{ label: 'Download PO PDF', cmd: `pdf:${po.id}`, tone: 'primary', client: true }], done: true, doc: po.id } });
}

function lockVersion(s, po, reason, by, via) {
  po.version = (po.version || 0) + 1;
  const now = Date.now();
  po.versions.push({ v: po.version, ts: now, lines: snapshot(po), total: poTotal(po), delivery: po.delivery, reason, by });
  po.status = 'Confirmed';
  po.confirmedTs = now;
  po.ack = { status: 'pending', ts: now };
  delete po.reviseReason;
  liveLines(po).forEach(l => { l.checks = []; delete l.ask; });
  log(po, by, via, null, 'locked', po.version - 1 || null, `v${po.version}`, reason);
  po.messages.push(vendorMessage(po));
}

function vendorMessage(po) {
  const v = vendorOf(po.vendorId);
  const lines = liveLines(po);
  const rev = po.version > 1;
  const tg = lines.map(l => `${pname(prod(l.productId), 'tanglish')} ${fmtQty(l.qty, l.unit)} × ${rupee(l.rate)} = ${rupee(lineTotal(l))}`).join('\n');
  const text = `Vanakkam ${v.contact} anna! Vel Mart ${rev ? 'REVISED ' : ''}order ${po.id} (v${po.version}):\n${tg}\nMothham ${rupee(poTotal(po))}.${po.delivery ? ` Delivery: ${deliveryText(po.delivery, 'tanglish')}.` : ''}\nSari-na "OK" nu reply pannunga. Maatram irundha sollunga.`;
  const say = L => `${L === 'ta' ? 'வணக்கம்' : 'Vanakkam'} ${v.contact}. ${L === 'ta' ? 'வேல் மார்ட் ஆர்டர்' : 'Vel Mart order'} ${po.id.replace('PO-', '')}. ${lines.map(l => lineSay(l, L)).join('. ')}. ${TOTAL[L]} ${amountWords(poTotal(po), L)}. ${po.delivery ? `${DELIV[L]} ${deliveryText(po.delivery, L)}.` : ''} ${L === 'ta' ? 'சரி என்றால் ஓகே என்று பதில் அனுப்புங்கள்.' : 'Sari-na OK nu reply pannunga.'}`;
  return { id: uid('vm'), ts: Date.now(), from: 'Shop', kind: rev ? 'revision' : 'confirmation', v: po.version, text, say: say('ta'), sayAlt: say('tanglish'), lang: 'ta' };
}

// ── Vendor replies to the confirmation (acknowledge or dispute) ─
export function vendorReply(poId, text, meta = {}) {
  text = String(text || '').trim();
  if (!text) return;
  store.update(s => {
    const po = getPO(poId);
    if (!po) return;
    po.messages.push({ id: uid('vm'), ts: Date.now(), from: 'Vendor', text, via: meta.via || 'text', kind: 'reply' });
    const call = currentCall(po.vendorId) || newCall(s, po.vendorId);
    pushTurn(call, { speaker: 'Vendor', text, via: meta.via || 'text', channel: 'whatsapp' });
    const r = interpretTurn(text, { products: s.products, vendors: s.suppliers, speaker: 'Vendor', lineFor: pid => findLine(po, pid), ref: () => ({}) });
    const disputes = [];
    for (const it of r.items) {
      const l = it.productId && findLine(po, it.productId);
      if (!l) continue;
      if (it.remove) disputes.push({ l, field: 'unavailable', from: l.qty, to: 0 });
      else if (it.rate != null && it.rate !== l.rate) disputes.push({ l, field: 'rate', from: l.rate, to: it.rate });
      else if (it.qty != null && it.qty !== l.qty) disputes.push({ l, field: 'qty', from: l.qty, to: it.qty });
    }
    if (disputes.length) {
      po.status = 'Disputed';
      po.ack = { status: 'disputed', ts: Date.now() };
      for (const d of disputes) {
        d.l.dispute = { field: d.field, from: d.from, to: d.to, text, ts: Date.now() };
        if (d.field === 'rate') d.l.ladder.push({ rate: d.to, by: 'Vendor', kind: 'dispute', ts: Date.now() });
        log(po, 'Vendor', meta.via || 'text', d.l, 'dispute', d.from, d.to, text);
        const what = d.field === 'rate' ? `rate ${rupee(d.from)} → ${rupee(d.to)}` : d.field === 'qty' ? `${fmtQty(d.from, d.l.unit)} → ${fmtQty(d.to, d.l.unit)}` : 'not available';
        const accept = d.field === 'unavailable' ? 'Remove line' : `Accept ${d.field === 'rate' ? rupee(d.to) : fmtQty(d.to, d.l.unit)}`;
        const keep = d.field === 'unavailable' ? 'Keep & ask again' : `Keep ${d.field === 'rate' ? rupee(d.from) : fmtQty(d.from, d.l.unit)}`;
        ask(call, po, `${vendorOf(po.vendorId).name} disputes ${nameOf(d.l)}: ${what}. Only this line is reopened.`,
          [{ label: accept, cmd: `dispute-accept:${d.l.lid}`, tone: 'primary' }, { label: keep, cmd: `dispute-keep:${d.l.lid}` }],
          { lid: d.l.lid, severity: 'amber', yes: `dispute-accept:${d.l.lid}`, no: `dispute-keep:${d.l.lid}` });
      }
      return;
    }
    if (r.yes || r.confirm || tokens(text).some(t => V.ARRIVED.has(t) || ['anuppuren', 'anupuren', 'anuppurom', 'ok', 'okay'].includes(t))) ackPO(s, po, text, meta.via || 'text', call);
    else lalia(call, `${vendorOf(po.vendorId).name} replied: “${text}”. No change to ${po.id}.`);
  });
}

function ackPO(s, po, text, via, call) {
  if (po.status !== 'Confirmed') return;
  po.status = 'Acknowledged';
  po.ack = { status: 'acked', ts: Date.now(), text };
  log(po, 'Vendor', via, null, 'acknowledged', null, `v${po.version}`, text);
  if (call) lalia(call, `${vendorOf(po.vendorId).name} acknowledged ${po.id} v${po.version}.`);
}

function resolveDispute(s, po, lid, accept, call) {
  const l = po.lines.find(x => x.lid === lid);
  if (!l || !l.dispute) return;
  const d = l.dispute;
  delete l.dispute;
  if (accept) {
    if (d.field === 'rate') setRate(po, l, d.to, { by: 'Vendor', via: 'tap', kind: 'agreed', text: d.text });
    else if (d.field === 'qty') setQty(po, l, d.to, { by: 'Vendor', via: 'tap', text: d.text });
    else { l.removed = true; log(po, 'Vendor', 'tap', l, 'removed', fmtQty(l.qty, l.unit), null, d.text); }
    po.pendingReason = [po.pendingReason, `Vendor dispute accepted: ${nameOf(l)} ${d.field === 'rate' ? `${rupee(d.from)} → ${rupee(d.to)}` : d.field === 'qty' ? `${fmtQty(d.from, l.unit)} → ${fmtQty(d.to, l.unit)}` : 'not available'}`].filter(Boolean).join('; ');
  } else {
    po.messages.push({ id: uid('vm'), ts: Date.now(), from: 'Shop', kind: 'note', text: `${nameOf(l)}: we keep ${d.field === 'rate' ? rupee(d.from) : fmtQty(d.from, l.unit)} as agreed in v${po.version}.` });
  }
  if (po.lines.some(x => x.dispute)) return;
  if (po.pendingReason) {
    lockVersion(s, po, po.pendingReason, 'Shop', 'tap');
    delete po.pendingReason;
    lalia(call, `Locked ${po.id} v${po.version} (${rupee(poTotal(po))}) with the change. ${vendorOf(po.vendorId).name} re-notified.`,
      { extra: { actions: [{ label: `Download v${po.version} PDF`, cmd: `pdf:${po.id}`, tone: 'primary', client: true }], done: true } });
  } else {
    po.status = 'Confirmed';
    po.ack = { status: 'pending', ts: Date.now() };
    lalia(call, `${po.id} v${po.version} stands as agreed. ${vendorOf(po.vendorId).name} asked to acknowledge again.`);
  }
}

// ── Call controls ───────────────────────────────────────────
export function endCall(vendorId) {
  store.update(() => { const c = currentCall(vendorId); if (c) { c.ended = true; c.endedTs = Date.now(); } });
}
export function startCall(vendorId) {
  store.update(s => { const c = currentCall(vendorId); if (c) { c.ended = true; c.endedTs = Date.now(); } newCall(s, vendorId); s.settings.vendorId = vendorId; });
}
export function cancelPO(poId) {
  store.update(() => {
    const po = getPO(poId);
    if (!po || !['Draft', 'Revising'].includes(po.status)) return;
    if (po.version) { // a revision was abandoned: go back to the locked version
      const last = po.versions[po.versions.length - 1];
      po.lines = last.lines.map(x => ({ ...po.lines.find(l => l.lid === x.lid), ...x, removed: false, checks: [], notes: [] }));
      po.status = 'Confirmed';
      delete po.reviseReason;
      log(po, 'Shop', 'tap', null, 'revision-dropped', null, `v${po.version}`, 'Changes discarded');
    } else {
      po.status = 'Cancelled';
      log(po, 'Shop', 'tap', null, 'cancelled', null, null, 'Draft cancelled');
    }
  });
}

// ── Delivery check (goods received note) ────────────────────
export function grnStart(poId) {
  store.update(s => {
    const po = getPO(poId);
    if (!po || po.grn && !po.grn.posted) return;
    s.seq.grn = (s.seq.grn || 0) + 1;
    po.grn = { id: 'GRN-' + s.seq.grn, ts: Date.now(), posted: false, lines: {}, bill: {}, turns: [] };
    liveLines(po).forEach(l => { po.grn.lines[l.lid] = { received: null, damaged: 0, state: 'pending', note: '' }; po.grn.bill[l.lid] = { qty: l.qty, rate: l.rate }; });
  });
}

/** Staff say what arrived, or read out the vendor's bill. */
export function grnSpeak(poId, text, meta = {}) {
  text = String(text || '').trim();
  if (!text) return;
  store.update(s => {
    const po = getPO(poId);
    if (!po?.grn || po.grn.posted) return;
    const g = po.grn;
    g.turns.push({ id: uid('gt'), ts: Date.now(), speaker: 'Staff', text, via: meta.via || 'text' });
    const billMode = tokens(text).some(t => ['bill', 'billu', 'invoice', 'billing'].includes(t));
    const r = interpretTurn(text, { products: s.products, vendors: s.suppliers, speaker: billMode ? 'Vendor' : 'Staff', lineFor: pid => findLine(po, pid), ref: () => ({}) });
    const notes = [];
    for (const it of r.items) {
      const l = it.productId && findLine(po, it.productId);
      if (!l) { if (it.productId || it.raw) notes.push(`${it.productId ? pname(prod(it.productId), 'en') : `“${it.raw}”`} is not on ${po.id}`); continue; }
      if (billMode) {
        if (it.rate != null) g.bill[l.lid].rate = it.rate;
        if (it.qty != null) g.bill[l.lid].qty = it.qty;
        notes.push(`bill: ${nameOf(l)}${it.qty != null ? ' ' + fmtQty(it.qty, l.unit) : ''}${it.rate != null ? ' @ ' + rupee(it.rate) : ''}`);
        continue;
      }
      const gl = g.lines[l.lid];
      if (it.qty != null) gl.received = it.qty;
      else if (it.full) gl.received = l.qty;
      if (it.damaged) gl.damaged = it.damaged;
      if (it.damagedUnknown) gl.note = 'Damage reported, quantity not said';
      if (gl.received != null) gl.state = 'set';
      notes.push(`${nameOf(l)}: ${gl.received != null ? `${fmtQty(gl.received, l.unit)} of ${fmtQty(l.qty, l.unit)} arrived` : 'quantity not said'}${gl.damaged ? `, ${fmtQty(gl.damaged, l.unit)} damaged` : ''}`);
    }
    const pending = liveLines(po).filter(l => g.lines[l.lid]?.state !== 'set');
    const msg = `${notes.length ? notes.join('; ') + '.' : "Didn't catch an item or quantity."}${pending.length && !billMode ? ` Still to check: ${pending.map(l => `${nameOf(l)} ${fmtQty(l.qty, l.unit)}`).join(', ')}.` : ''}`;
    g.turns.push({ id: uid('gt'), ts: Date.now(), speaker: 'Lalia', text: msg, say: msg, lang: 'en', spoken: false });
  });
}

export function grnSet(poId, lid, patch, bill = false) {
  store.update(() => {
    const po = getPO(poId);
    if (!po?.grn || po.grn.posted) return;
    const tgt = bill ? po.grn.bill[lid] : po.grn.lines[lid];
    Object.assign(tgt, patch);
    if (!bill && tgt.received != null) tgt.state = 'set';
  });
}

/** Shortages, damage, rate differences and the vendor bill check. */
export function grnReport(po) {
  const rows = liveLines(po).map(l => {
    const g = po.grn.lines[l.lid] || {};
    const b = po.grn.bill[l.lid] || { qty: l.qty, rate: l.rate };
    const received = g.received ?? null;
    const damaged = g.damaged || 0;
    const accepted = received != null ? round(Math.max(0, received - damaged), 3) : null;
    const billQty = Number(b.qty), billRate = Number(b.rate);
    const shortage = received != null ? round(Math.max(0, billQty - received), 3) : 0;
    const rateDiff = round(billRate - l.rate, 2);
    const payable = accepted != null ? round(accepted * l.rate, 2) : 0;
    const billed = round(billQty * billRate, 2);
    const issues = [];
    if (received != null && received < l.qty) issues.push(`short ${fmtQty(round(l.qty - received, 3), l.unit)}`);
    if (received != null && received > l.qty) issues.push(`extra ${fmtQty(round(received - l.qty, 3), l.unit)}`);
    if (damaged) issues.push(`damaged ${fmtQty(damaged, l.unit)} (return)`);
    if (rateDiff) issues.push(`billed ${rupee(billRate)} vs agreed ${rupee(l.rate)}`);
    if (received != null && billQty > received) issues.push(`billed ${fmtQty(billQty, l.unit)} but received ${fmtQty(received, l.unit)}`);
    return { l, state: g.state, received, damaged, accepted, billQty, billRate, shortage, rateDiff, payable, billed, issues };
  });
  const billed = round(rows.reduce((a, r) => a + r.billed, 0), 2);
  const payable = round(rows.reduce((a, r) => a + r.payable, 0), 2);
  return { rows, billed, payable, creditNote: round(Math.max(0, billed - payable), 2), complete: rows.every(r => r.state === 'set') };
}

export function postGRN(poId) {
  let result = null;
  store.update(s => {
    const po = getPO(poId);
    if (!po?.grn || po.grn.posted) return;
    const rep = grnReport(po);
    if (!rep.complete) { result = { error: 'Check every line first' }; return; }
    const v = vendorOf(po.vendorId);
    const now = Date.now();
    for (const r of rep.rows) {
      const p = prod(r.l.productId);
      if (!p) continue;
      if (r.accepted) updateProduct(p.id, { stock: round(p.stock + r.accepted, 3), cost: r.l.rate });
    }
    Object.assign(po.grn, { posted: true, postedTs: now, report: { billed: rep.billed, payable: rep.payable, creditNote: rep.creditNote } });
    po.status = 'Received';
    po.receivedTs = now;
    po.payable = rep.payable;
    log(po, 'Staff', 'tap', null, 'received', null, po.grn.id, `Payable ${rupee(rep.payable)}`);
    const proof = { text: po.grn.turns.filter(t => t.speaker === 'Staff').map(t => t.text).join(' · ') || 'Checked on screen', via: po.grn.turns.some(t => t.via === 'mic') ? 'mic' : 'tap' };
    s.seq.ledger = (s.seq.ledger || 0) + 1;
    s.ledger.push({ id: 'LG-' + s.seq.ledger, party: 'vendor', partyId: v.id, type: 'purchase', amount: rep.billed, ts: now, due: now + v.creditDays * DAY, ref: po.id, note: `Vendor bill for ${po.id} (${po.grn.id})`, proof });
    if (rep.creditNote > 0) {
      s.seq.ledger++;
      const why = rep.rows.filter(r => r.issues.length).map(r => `${nameOf(r.l)}: ${r.issues.join(', ')}`).join('; ');
      s.ledger.push({ id: 'LG-' + s.seq.ledger, party: 'vendor', partyId: v.id, type: 'credit-note', amount: rep.creditNote, ts: now, due: null, ref: `CN-${po.grn.id.slice(4)}`, note: `Credit note for ${po.id}: ${why}`, proof });
    }
    result = rep;
  });
  return result;
}

// ── Credit book: payments by voice ──────────────────────────
const CUSTOMER_ALIASES = { lakshmi: ['lakshmi paati', 'lakshmi patti', 'lakshmi amma', 'lakshmi', 'paati'], hostel: ['sri murugan hostel', 'murugan hostel', 'hostel', 'warden'], annapoorna: ['annapoorna mess', 'annapoorna', 'mess'] };

/** "Murugan Traders-ku 2000 kuduthachu" → a proposed ledger entry (not posted until confirmed). */
export function parseLedgerSpeech(text) {
  const s = S();
  const n = ` ${normalize(text)} `;
  let best = null;
  const consider = (party, id, aliases) => aliases.forEach(a => { const al = normalize(a); if (n.includes(` ${al} `) && (!best || al.length > best.alias.length)) best = { party, id, alias: al }; });
  s.suppliers.forEach(v => consider('vendor', v.id, v.aliases || [v.name]));
  s.customers.forEach(c => consider('customer', c.id, CUSTOMER_ALIASES[c.id] || [c.name.toLowerCase()]));
  if (!best) return { error: 'Say who it is for, e.g. “Murugan Traders” or “Lakshmi Paati”.' };
  const rest = n.replace(` ${best.alias} `, ' ');
  const amount = parseAmount(rest);
  if (amount == null) return { error: 'No amount heard. Say it like “rendaayiram” or “2000”.', party: best.party, partyId: best.id };
  const toks = tokens(text);
  const method = toks.some(t => ['upi', 'gpay', 'phonepe', 'paytm', 'online'].includes(t)) ? 'UPI' : toks.some(t => ['cheque', 'check'].includes(t)) ? 'Cheque' : 'Cash';
  const creditSale = best.party === 'customer' && toks.some(t => ['kadan', 'kadana', 'credit', 'baaki', 'baki', 'account'].includes(t)) && !toks.some(t => ['kuduthanga', 'kuduthaanga', 'paid', 'anuppinaanga', 'anuppinanga', 'kattinanga'].includes(t));
  const type = best.party === 'vendor' ? 'payment' : creditSale ? 'sale' : 'receipt';
  return { party: best.party, partyId: best.id, amount, method, type };
}

export function postLedger(entry, proof) {
  store.update(s => {
    s.seq.ledger = (s.seq.ledger || 0) + 1;
    const now = Date.now();
    const due = entry.type === 'sale' ? now + 15 * DAY : null;
    s.ledger.push({ id: 'LG-' + s.seq.ledger, ts: now, due, ref: entry.ref || '', note: entry.note || '', ...entry, proof: proof || null });
  });
}

/** Purchases confirmed or received today (for the daily summary). */
export function todaysPurchases() {
  const t0 = startOfToday();
  return S().pos.filter(p => p.status !== 'Cancelled' && p.version && ((p.confirmedTs || 0) >= t0 || (p.receivedTs || 0) >= t0));
}
export const confirmBlockers = (po, call) => blockers(po, call);
