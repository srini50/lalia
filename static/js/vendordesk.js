// vendordesk.js — Vendor Desk (main page).
//
// Left: vendors, pending acknowledgements, deliveries due. Centre: the live call
// transcript with speaker labels and a 🔊 per line, the recorder and demo lines.
// Right: the draft / confirmed purchase order with confidence colours, changes
// highlighted, price ladders, versions, change log, vendor messages and the
// delivery check against the PO and the vendor's bill.

import * as store from './store.js';
import * as ve from './vendor-engine.js';
import * as voice from './voice.js';
import * as docs from './docs.js';
import * as stt from './stt.js';
import { liveLines, lineTotal, poTotal, lastPaid, usualQty, rateTable, balanceInfo, OPEN_PO } from './purchasing.js';
import { amountWords } from './amounts.js';
import { pname } from './i18n.js';
import { $, $$, esc, rupee, fmtQty, clock, dateTime, timeAgo, startOfToday, round, toast, DAY, markUnclear } from './utils.js';

const SCENARIOS = [
  { group: 'Order call · Murugan Traders (the spec, step by step)', items: [
    { n: 1, kind: 'call', speaker: 'Shop', vendor: 'murugan', text: 'Murugan Traders, 50 kilo vengayam, 25 kilo urulai, rate enna?' },
    { n: 2, kind: 'call', speaker: 'Vendor', vendor: 'murugan', text: 'Vengayam 28, urulai 32, naalaikku kaalaila delivery.' },
    { n: 3, kind: 'call', speaker: 'Shop', vendor: 'murugan', text: 'Vengayam 40 kilo dhaan' },
    { n: 4, kind: 'call', speaker: 'Shop', vendor: 'murugan', text: 'Rate 26 nu sonnaru' },
    { n: 5, kind: 'call', speaker: 'Shop', vendor: 'murugan', text: 'Urulai remove pannu' },
    { n: 6, kind: 'call', speaker: 'Shop', vendor: 'murugan', text: 'Add 10 kilo inji' },
    { n: 7, kind: 'call', speaker: 'Vendor', vendor: 'murugan', text: 'Inji 125' },
    { n: 8, kind: 'call', speaker: 'Shop', vendor: 'murugan', text: 'Inji 115 ku tharuviya?' },
    { n: 9, kind: 'call', speaker: 'Vendor', vendor: 'murugan', text: '120 final' },
    { n: 10, kind: 'call', speaker: 'Shop', vendor: 'murugan', text: 'Seri, confirm' },
  ] },
  { group: 'After confirming', items: [
    { n: 11, kind: 'reply', vendor: 'murugan', label: 'Vendor acknowledges', text: 'OK, anuppuren' },
    { n: 12, kind: 'reply', vendor: 'murugan', label: 'Vendor disputes a line', text: 'Inji 120 illa, 130' },
    { n: 13, kind: 'call', speaker: 'Shop', vendor: 'murugan', label: 'Change after confirm → v2', text: 'Inji 8 kilo dhaan' },
  ] },
  { group: 'Delivery check', items: [
    { n: 14, kind: 'staff', vendor: 'murugan', text: 'Vengayam 38 kilo dhaan vandhuchu, oru moota azhugi' },
    { n: 15, kind: 'staff', vendor: 'murugan', text: 'Inji full-a vandhuchu' },
    { n: 16, kind: 'staff', vendor: 'murugan', label: "Read the vendor's bill", text: 'Bill la vengayam 28' },
  ] },
  { group: 'Noise, accents and misheard input', items: [
    { n: 17, kind: 'call', speaker: 'Shop', vendor: 'murugan', label: 'Confusable number', text: 'Murugan, ezhu kilo vengayam' },
    { n: 18, kind: 'call', speaker: 'Shop', vendor: 'murugan', label: 'Fifteen or fifty?', text: 'Thakkali fifteen kilo' },
    { n: 19, kind: 'call', speaker: 'Vendor', vendor: 'murugan', label: 'Rate far from last time', text: 'Vengayam 38' },
    { n: 20, kind: 'call', speaker: 'Shop', vendor: 'murugan', label: 'Same item twice', text: '50 kilo vengayam, 20 kilo vengayam' },
    { n: 21, kind: 'call', speaker: 'Shop', vendor: 'murugan', label: '10× usual quantity', text: 'Urulai 300 kilo' },
    { n: 22, kind: 'call', speaker: 'Shop', label: 'Sack ↔ kilo', text: 'Kaveri, rendu moota arisi' },
    { n: 23, kind: 'call', speaker: 'Shop', label: 'Litre or packet?', text: 'Selvam, 60 paal' },
    { n: 24, kind: 'call', speaker: 'Shop', label: 'Noisy line, unknown word', text: 'Balaji, 10 packet biskat, 5 kilo zxqv' },
  ] },
];

const S = () => store.get();
const prod = id => S().products.find(p => p.id === id);
const vendorId = () => S().settings.vendorId || S().suppliers[0].id;
const vendorOf = id => S().suppliers.find(v => v.id === id);
const visible = () => !!$('#vendorView');

let sigs = {};
let vtab = 'call';
let poTab = 'log';
let poSel = null;           // explicitly selected PO (else the vendor's current one)
let viewVersion = null;     // viewing an older locked version
let speaker = 'Shop';
let mic = null, sideMic = null;
let firstRender = true;

function memo(key, sig, fn) { if (sigs[key] === sig) return; sigs[key] = sig; fn(); }

function selectedPO() {
  const v = vendorId();
  const pick = poSel && S().pos.find(p => p.id === poSel && p.vendorId === v);
  return pick || ve.currentPO(v) || S().pos.filter(p => p.vendorId === v && p.status !== 'Cancelled').sort((a, b) => b.createdTs - a.createdTs)[0] || null;
}
const lockedPO = v => S().pos.filter(p => p.vendorId === v && ['Confirmed', 'Acknowledged', 'Disputed', 'Revising'].includes(p.status)).sort((a, b) => b.createdTs - a.createdTs)[0] || null;

// ── Init ────────────────────────────────────────────────────
export function init() {
  $$('.seg-tab').forEach(b => b.addEventListener('click', () => { vtab = b.dataset.vtab; render(true); }));
  $$('[data-speaker]').forEach(b => b.addEventListener('click', () => setSpeaker(b.dataset.speaker)));
  $('#vdForm').addEventListener('submit', e => {
    e.preventDefault();
    const t = $('#vdText').value.trim();
    if (!t) return;
    $('#vdText').value = '';
    say(t, { via: 'text' });
  });
  setupMic($('#vdMic'), {
    onStart: () => { $('#vdHint').innerHTML = `<b class="text-red"><i class="bi bi-record-circle"></i> Listening to ${speaker}…</b> release (or tap again) to add the line`; },
    onInterim: t => { $('#vdHint').innerHTML = `<i class="wi-whisper" aria-hidden="true"></i> ${esc(speaker)}: ${esc(t)}`; },
    onFinal: (t, meta) => {
      setHint();
      if (!t) { toast("Didn't catch that. Try again."); return; }
      const id = say(t, { via: 'mic', duration: meta.duration, provider: meta.provider, confidence: meta.confidence, unclear: meta.unclear });
      if (id && meta.audioUrl) voice.attachRecording(id, meta.audioUrl);
    },
  });
  stt.onStatus(setHint);
  $('#vdScenarios').innerHTML = SCENARIOS.map(g => `
    <div class="sc-group"><p class="sc-title">${esc(g.group)}</p><div class="sc-chips">${g.items.map(sc => `
      <button type="button" class="sc-chip k-${sc.kind} ${sc.speaker ? 's-' + sc.speaker.toLowerCase() : ''}" data-sc="${sc.n}" title="${esc(sc.text)}">
        <span class="sc-n">${sc.n}</span><span class="sc-who">${sc.kind === 'reply' ? 'Vendor · WhatsApp' : sc.kind === 'staff' ? 'Staff' : sc.speaker}</span>
        <span class="sc-txt">${sc.label ? `<b>${esc(sc.label)}</b> · ` : ''}“${esc(sc.text)}”</span>
      </button>`).join('')}</div></div>`).join('');
  document.addEventListener('click', onClick);
  $('#vendorView').addEventListener('submit', onSubmit);
  $('#vendorView').addEventListener('change', onChange);
}

function setHint() {
  const server = stt.status.providers.map(stt.providerName).join(' → ');
  $('#vdHint').innerHTML = `Hold the mic (or tap to start and stop). Lalia labels each line with the speaker.
    <span class="stt-chip"><i class="bi bi-soundwave"></i> ${server ? `${esc(server)}` : 'browser speech recognition · Wispr/Whisper key not set'}</span><span class="stt-chip ${stt.status.translate ? '' : 'off'}"><i class="bi bi-translate"></i> ${stt.status.translate ? esc(stt.status.translate) : 'translation: key not set'}</span>`;
}

function setSpeaker(sp) {
  speaker = sp;
  $$('[data-speaker]').forEach(b => { b.classList.toggle('on', b.dataset.speaker === sp); b.setAttribute('aria-checked', String(b.dataset.speaker === sp)); });
}

function say(text, meta) {
  const id = ve.turn(vendorId(), speaker, text, meta);
  if (id) stt.attachEnglish(text, () => S().calls.flatMap(c => c.turns).find(t => t.id === id));
  poSel = null;
  viewVersion = null;
  if ($('#vdAlternate').checked) setSpeaker(speaker === 'Shop' ? 'Vendor' : 'Shop');
  return id;
}

/** Hold to talk, or tap to start and tap again to stop. */
function setupMic(btn, { onStart, onInterim, onFinal }) {
  let pressAt = 0, tap = false;
  const start = () => {
    if (!voice.canListen) { toast('Voice input needs Chrome or Edge. Type, or use the demo lines.'); return; }
    voice.stopSpeaking();
    tap = false;
    btn.classList.add('recording');
    onStart?.();
    mic = voice.listen({
      lang: S().settings.asrLang,
      onInterim,
      onFinal: (t, meta) => { mic = null; btn.classList.remove('recording'); onFinal(t, meta); },
      onError: err => {
        if (err === 'fallback') store.quiet(s => { s.settings.asrLang = 'en-IN'; });
        toast(voice.micError(err));
      },
    });
  };
  btn.addEventListener('contextmenu', e => e.preventDefault());
  btn.addEventListener('pointerdown', e => {
    e.preventDefault();
    if (mic && tap) { mic.stop(); return; }
    if (mic) return;
    pressAt = Date.now();
    try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    start();
  });
  btn.addEventListener('pointerup', () => {
    if (!mic || tap) return;
    if (Date.now() - pressAt < 350) { tap = true; return; }
    mic.stop();
  });
  btn.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); if (mic) mic.stop(); else start(); } });
}

/** Tap-to-toggle mic for the smaller inputs (vendor reply, delivery check). */
function toggleSideMic(btn, onText) {
  if (sideMic) { sideMic.stop(); return; }
  if (!voice.canListen) { toast('Voice input needs Chrome or Edge.'); return; }
  btn.classList.add('recording');
  sideMic = voice.listen({
    lang: S().settings.asrLang, record: true,
    onFinal: (t, meta) => { sideMic = null; btn.classList.remove('recording'); if (t) onText(t, meta); else toast("Didn't catch that."); },
    onError: err => toast(voice.micError(err)),
  });
}

// ── Events ──────────────────────────────────────────────────
function runScenario(sc) {
  voice.stopSpeaking();
  if (sc.vendor && sc.vendor !== vendorId()) store.update(s => { s.settings.vendorId = sc.vendor; });
  const v = sc.vendor || vendorId();
  if (sc.kind === 'call') {
    setSpeaker(sc.speaker);
    say(sc.text, { via: 'demo' });
    return;
  }
  if (sc.kind === 'reply') {
    const po = lockedPO(v);
    if (!po) { toast('Confirm the order first (line 10), then the vendor can reply.'); return; }
    poSel = po.id; poTab = 'messages';
    ve.vendorReply(po.id, sc.text, { via: 'demo' });
    return;
  }
  if (sc.kind === 'staff') {
    const po = S().pos.filter(p => p.vendorId === v && ['Confirmed', 'Acknowledged'].includes(p.status)).sort((a, b) => b.createdTs - a.createdTs)[0];
    if (!po) { toast('There is no confirmed order waiting for delivery. Play lines 1–10 first.'); return; }
    poSel = po.id; poTab = 'delivery';
    if (!po.grn || po.grn.posted) ve.grnStart(po.id);
    ve.grnSpeak(po.id, sc.text, { via: 'demo' });
  }
}

function onClick(e) {
  if (!e.target.closest('#vendorView')) return;
  const el = e.target.closest('[data-sc],[data-vendor],[data-vcmd],[data-play-turn],[data-play-msg],[data-vd],[data-potab],[data-po],[data-version],[data-vreply],[data-vgrn]');
  if (!el) return;
  const s = S();
  if (el.dataset.sc) { runScenario(SCENARIOS.flatMap(g => g.items).find(x => String(x.n) === el.dataset.sc)); return; }
  if (el.dataset.vendor) { poSel = el.dataset.po || null; viewVersion = null; store.update(st => { st.settings.vendorId = el.dataset.vendor; }); return; }
  if (el.dataset.po) { poSel = el.dataset.po; viewVersion = null; vtab = 'call'; render(true); return; }
  if (el.dataset.potab) { poTab = el.dataset.potab; render(true); return; }
  if ('version' in el.dataset) { viewVersion = el.dataset.version ? Number(el.dataset.version) : null; render(true); return; }
  if (el.dataset.vreply) { const po = selectedPO(); if (po) ve.vendorReply(po.id, el.dataset.vreply, { via: 'demo' }); return; }
  if (el.dataset.vgrn) { const po = selectedPO(); if (po) ve.grnSpeak(po.id, el.dataset.vgrn, { via: 'demo' }); return; }
  if (el.dataset.vcmd) {
    const cmd = el.dataset.vcmd;
    if (cmd.startsWith('pdf:')) { const po = s.pos.find(p => p.id === cmd.slice(4)); if (po) pdf(() => docs.poPdf(po, vendorOf(po.vendorId), s.products)); return; }
    const call = ve.currentCall(vendorId()) || s.calls.find(c => c.turns.some(t => t.id === el.dataset.turn));
    if (call) ve.command(call.id, el.dataset.turn || null, cmd);
    return;
  }
  if (el.dataset.playTurn) {
    const t = s.calls.flatMap(c => c.turns).find(x => x.id === el.dataset.playTurn) || s.pos.flatMap(p => p.grn?.turns || []).find(x => x.id === el.dataset.playTurn);
    if (!t) return;
    voice.stopSpeaking();
    if (t.speaker === 'Lalia') voice.speak(t.say || t.text, { lang: t.lang || 'en', alt: t.sayAlt });
    else voice.replay(t.id, t.text);
    return;
  }
  if (el.dataset.playMsg) {
    const m = s.pos.flatMap(p => p.messages).find(x => x.id === el.dataset.playMsg);
    if (!m) return;
    voice.stopSpeaking();
    if (m.say) voice.speak(m.say, { lang: m.lang || 'ta', alt: m.sayAlt });
    else voice.replay(m.id, m.text);
    return;
  }
  const po = selectedPO();
  switch (el.dataset.vd) {
    case 'summary-pdf': {
      const list = ve.todaysPurchases();
      if (!list.length) { toast('No purchase orders confirmed or received today yet.'); return; }
      pdf(() => docs.dailySummaryPdf(list, s.suppliers, s.products));
      return;
    }
    case 'new-call': ve.startCall(vendorId()); poSel = null; toast(`New call with ${vendorOf(vendorId()).name}`); return;
    case 'end-call': ve.endCall(vendorId()); toast('Call saved to history'); return;
    case 'readback': { const c = ve.currentCall(vendorId()) || ve.currentCall(po?.vendorId); if (c) ve.command(c.id, null, 'readback'); else toast('Start the call first'); return; }
    case 'confirm': {
      let c = ve.currentCall(po.vendorId);
      if (!c) { ve.startCall(po.vendorId); c = ve.currentCall(po.vendorId); }
      ve.command(c.id, null, 'confirm');
      return;
    }
    case 'discard': if (po && confirm(po.version ? `Discard the changes and go back to v${po.version}?` : `Cancel draft ${po.id}?`)) ve.cancelPO(po.id); return;
    case 'po-pdf': if (po) pdf(() => docs.poPdf(po, vendorOf(po.vendorId), s.products, viewVersion || po.version)); return;
    case 'grn-start': if (po) { ve.grnStart(po.id); poTab = 'delivery'; } return;
    case 'grn-post': {
      if (!po) return;
      const rep = ve.grnReport(po);
      if (!rep.complete) { toast('Check every line first (received quantity).'); return; }
      if (!confirm(`Post ${po.grn.id}? Stock and cost prices update, and ${rupee(rep.billed)} is added to ${vendorOf(po.vendorId).name}'s payable${rep.creditNote ? ` with a credit note of ${rupee(rep.creditNote)}` : ''}.`)) return;
      ve.postGRN(po.id);
      toast(`${po.grn.id} posted: stock, cost and payables updated`);
      return;
    }
    case 'grn-pdf': if (po?.grn) pdf(() => docs.grnPdf(po, vendorOf(po.vendorId), s.products, ve.grnReport(po))); return;
    case 'mismatch-pdf': if (po?.grn) pdf(() => docs.mismatchPdf(po, vendorOf(po.vendorId), s.products, ve.grnReport(po))); return;
    case 'grn-full': { const lid = el.dataset.lid; const l = po.lines.find(x => x.lid === lid); ve.grnSet(po.id, lid, { received: l.qty }); return; }
    case 'grn-none': ve.grnSet(po.id, el.dataset.lid, { received: 0 }); return;
    case 'reply-mic': toggleSideMic(el, (t, meta) => { const id = po && ve.vendorReply(po.id, t, { via: 'mic' }); if (meta.audioUrl && id) voice.attachRecording(id, meta.audioUrl); }); return;
    case 'grn-mic': toggleSideMic(el, t => po && ve.grnSpeak(po.id, t, { via: 'mic' })); return;
  }
}

function onSubmit(e) {
  const po = selectedPO();
  if (e.target.id === 'vdReplyForm') {
    e.preventDefault();
    const t = $('#vdReplyText').value.trim();
    if (t && po) ve.vendorReply(po.id, t, { via: 'text' });
  }
  if (e.target.id === 'vdGrnForm') {
    e.preventDefault();
    const t = $('#vdGrnText').value.trim();
    if (t && po) ve.grnSpeak(po.id, t, { via: 'text' });
  }
}

function onChange(e) {
  const inp = e.target.closest('[data-grn]');
  if (!inp) return;
  const po = selectedPO();
  const v = inp.value === '' ? null : Number(inp.value);
  if (v != null && (!Number.isFinite(v) || v < 0)) { toast('Enter a valid number'); render(true); return; }
  const [kind, lid, field] = inp.dataset.grn.split(':');
  ve.grnSet(po.id, lid, { [field]: v ?? (field === 'damaged' ? 0 : null) }, kind === 'bill');
}

function pdf(fn) { try { fn(); } catch (e) { toast(e.message); } }

// ── Render ──────────────────────────────────────────────────
export function render(force = false) {
  if (!visible()) return;
  if (force) sigs = {};
  const s = S();
  $('#vdDate').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $$('.seg-tab').forEach(b => b.classList.toggle('active', b.dataset.vtab === vtab));
  ['call', 'history', 'rates'].forEach(k => { $('#vtab-' + k).hidden = k !== vtab; });
  const minute = Math.floor(Date.now() / 60000);
  memo('stats', JSON.stringify([s.pos.map(p => [p.id, p.status, p.ack?.status, p.updatedTs]), s.ledger.length, minute]), renderStats);
  memo('vendors', JSON.stringify([vendorId(), s.pos.map(p => [p.id, p.status, p.ack?.status]), s.calls.map(c => [c.id, c.turns.length]), s.ledger.length, minute]), renderVendors);
  const call = ve.currentCall(vendorId());
  const lastCall = call || s.calls.filter(c => c.vendorId === vendorId()).sort((a, b) => b.ts - a.ts)[0];
  memo('callhead', JSON.stringify([vendorId(), call?.id, lastCall?.id, lastCall?.turns.length, minute]), () => renderCallHead(call, lastCall));
  if (vtab === 'call') memo('transcript', JSON.stringify([lastCall?.id, lastCall?.turns]), () => renderTranscript(lastCall));
  if (vtab === 'history') memo('history', JSON.stringify([vendorId(), s.calls.length, s.calls.map(c => c.turns.length), s.pos.map(p => [p.id, p.status, p.version])]), renderHistory);
  if (vtab === 'rates') memo('rates', JSON.stringify([vendorId(), s.pos.filter(p => p.status === 'Received').length, s.products.map(p => p.price)]), renderRates);
  const po = selectedPO();
  const focus = document.activeElement?.id;
  const keep = focus && ['vdReplyText', 'vdGrnText'].includes(focus) ? { id: focus, v: document.activeElement.value } : null;
  memo('po', JSON.stringify([po, poTab, viewVersion, s.settings.lang, call && ve.openQuestions(call).map(t => t.q?.lid), minute]), () => renderPO(po, call));
  if (keep) { const el = $('#' + keep.id); if (el && el.value === '') { el.value = keep.v; el.focus(); } }
  speakPending(lastCall, po);
  firstRender = false;
}

function renderStats() {
  const s = S();
  const open = s.pos.filter(p => OPEN_PO.includes(p.status));
  const acks = s.pos.filter(p => p.ack?.status === 'pending' && ['Confirmed'].includes(p.status));
  const disputes = s.pos.filter(p => p.status === 'Disputed');
  const tomorrow = startOfToday() + 2 * DAY;
  const due = s.pos.filter(p => ['Confirmed', 'Acknowledged'].includes(p.status) && p.delivery && new Date(p.delivery.date + 'T00:00:00').getTime() < tomorrow);
  const today = ve.todaysPurchases().reduce((a, p) => a + (p.payable ?? poTotal(p)), 0);
  const pay = s.suppliers.map(v => balanceInfo(s, 'vendor', v.id));
  const payable = pay.reduce((a, b) => a + b.balance, 0);
  const overdue = pay.reduce((a, b) => a + b.overdue, 0);
  $('#vdStats').innerHTML = `
    <div class="stat"><span class="stat-ic green"><i class="bi bi-file-earmark-text"></i></span><div><p>Open purchase orders</p><strong>${open.length}</strong><small>${open.filter(p => ['Draft', 'Revising'].includes(p.status)).length} draft</small></div></div>
    <div class="stat ${acks.length || disputes.length ? 'alert' : ''}"><span class="stat-ic violet"><i class="bi bi-check2-square"></i></span><div><p>Waiting for vendor</p><strong>${acks.length}</strong><small>${disputes.length ? `${disputes.length} disputed` : 'acknowledgements'}</small></div></div>
    <div class="stat"><span class="stat-ic blue"><i class="bi bi-truck"></i></span><div><p>Deliveries due</p><strong>${due.length}</strong><small>today &amp; tomorrow</small></div></div>
    <div class="stat"><span class="stat-ic saffron"><i class="bi bi-cart-check"></i></span><div><p>Purchased today</p><strong>${rupee(today)}</strong></div></div>
    <div class="stat ${overdue ? 'warn' : ''}"><span class="stat-ic amber"><i class="bi bi-wallet2"></i></span><div><p>Vendor payables</p><strong>${rupee(payable)}</strong><small>${overdue ? `<b class="warn-text">${rupee(overdue)} overdue</b>` : 'nothing overdue'}</small></div></div>`;
}

const STATUS_CLASS = { Draft: 'draft', Revising: 'draft', Confirmed: 'countered', Disputed: 'open', Acknowledged: 'accepted', Received: 'ok', Cancelled: 'rejected' };

function renderVendors() {
  const s = S();
  $('#vdVendors').innerHTML = `<p class="side-title">Vendors</p>` + s.suppliers.map(v => {
    const po = ve.currentPO(v.id);
    const bal = balanceInfo(s, 'vendor', v.id);
    const lastC = s.calls.filter(c => c.vendorId === v.id).sort((a, b) => b.ts - a.ts)[0];
    const lastPO = s.pos.filter(p => p.vendorId === v.id && p.status === 'Received').sort((a, b) => b.receivedTs - a.receivedTs)[0];
    return `
      <button class="vcard ${v.id === vendorId() ? 'on' : ''}" data-vendor="${v.id}">
        <span class="vc-av">${v.avatar}</span>
        <span class="vc-body">
          <strong>${esc(v.name)}</strong>
          <small>${esc(v.kind)} · ${esc(v.place)}</small>
          <span class="vc-meta">
            ${po ? `<span class="pill ${STATUS_CLASS[po.status]}">${po.id} ${po.status}</span>` : '<span class="muted">No open PO</span>'}
            ${bal.balance ? `<span class="vc-pay ${bal.overdue ? 'over' : ''}">${rupee(bal.balance)} due</span>` : ''}
          </span>
          <small class="muted">${lastC ? `Last call ${timeAgo(lastC.ts)}` : lastPO ? `Last delivery ${timeAgo(lastPO.receivedTs)}` : ''}</small>
        </span>
      </button>`;
  }).join('');
  const pend = s.pos.filter(p => p.status === 'Disputed' || (p.status === 'Confirmed' && p.ack?.status === 'pending'));
  const due = s.pos.filter(p => ['Confirmed', 'Acknowledged'].includes(p.status));
  $('#vdPending').innerHTML = `
    <p class="side-title">Pending acknowledgements</p>
    ${pend.length ? pend.map(p => `<button class="mini-row" data-vendor="${p.vendorId}" data-po="${p.id}"><span>${p.id} · ${esc(vendorOf(p.vendorId).name)}</span><span class="pill ${STATUS_CLASS[p.status]}">${p.status === 'Disputed' ? 'disputed' : `sent ${timeAgo(p.ack.ts)}`}</span></button>`).join('') : '<p class="empty sm">None</p>'}
    <p class="side-title">Deliveries expected</p>
    ${due.length ? due.map(p => `<button class="mini-row" data-vendor="${p.vendorId}" data-po="${p.id}"><span>${p.id} · ${esc(vendorOf(p.vendorId).name)}</span><span class="muted">${ve.deliveryText(p.delivery) || '—'}</span></button>`).join('') : '<p class="empty sm">None</p>'}`;
}

function renderCallHead(call, lastCall) {
  const v = vendorOf(vendorId());
  $('#vdCallHead').innerHTML = `
    <div class="ch-who"><span class="ch-av">${v.avatar}</span><div><h2>${esc(v.name)}</h2><p class="muted">${esc(v.kind)} · ${esc(v.contact)} · <a href="tel:${esc(v.phone.replace(/\s/g, ''))}">${esc(v.phone)}</a> · ${v.creditDays} days credit</p></div></div>
    <div class="ch-actions">
      ${call ? `<span class="live-dot"><i class="bi bi-record-circle-fill"></i> Call ${call.id} · ${call.turns.length} lines</span><button class="btn-ghost sm" data-vd="end-call"><i class="bi bi-telephone-x"></i> End call</button>` : `<span class="muted small">${lastCall ? `Last call ${timeAgo(lastCall.ts)}` : 'No calls yet'}</span>`}
      <button class="btn-primary sm" data-vd="new-call"><i class="bi bi-telephone-plus"></i> New call</button>
    </div>`;
}

const SPK = { Shop: ['shop', 'Shop'], Vendor: ['truck', 'Vendor'], Lalia: ['stars', 'Lalia'], Staff: ['person-badge', 'Staff'] };
const VIA = { mic: ['mic-fill', 'voice'], text: ['keyboard', 'typed'], demo: ['play-circle', 'demo'], tap: ['hand-index', 'tap'] };

function turnHtml(t, live) {
  const [icon, label] = SPK[t.speaker] || SPK.Lalia;
  const [vi, vl] = t.channel === 'whatsapp' ? ['whatsapp', 'WhatsApp'] : VIA[t.via] || ['', ''];
  const acts = t.actions ? `<div class="tt-actions">${t.actions.map(a => {
    const chosen = t.chosen === a.cmd;
    const dis = (t.done && !a.client) || (!live && !a.client);
    return `<button class="act ${a.tone || ''} ${chosen ? 'chosen' : ''}" data-vcmd="${esc(a.cmd)}" data-turn="${t.id}" ${dis ? 'disabled' : ''}>${chosen ? '<i class="bi bi-check2"></i> ' : ''}${esc(a.label)}</button>`;
  }).join('')}</div>` : '';
  return `
    <div class="tt tt-${t.speaker.toLowerCase()} ${t.actions && !t.done ? 'asking' : ''}">
      <div class="tt-head">
        <span class="spk spk-${t.speaker.toLowerCase()}"><i class="bi bi-${icon}"></i> ${label}</span>
        <span class="tt-meta">${clock(t.ts)}${vl ? ` · <i class="bi bi-${vi}"></i> ${vl}` : ''}${t.stt && t.stt !== 'browser' ? ` · ${esc(stt.providerName(t.stt))}` : ''}${t.confidence != null ? ` · ${Math.round(t.confidence * 100)}%` : ''}</span>
        <button class="tt-play" data-play-turn="${t.id}" title="Play this line" aria-label="Play this line"><i class="bi bi-volume-up"></i></button>
      </div>
      <div class="tt-text">${t.speaker === 'Lalia' ? esc(t.text) : `“${markUnclear(t.text, t.unclear)}”`}</div>
      ${t.en ? `<div class="translation"><span>EN</span> ${esc(t.en)}</div>` : ''}
      ${t.ignored?.length ? `<div class="tt-note"><i class="bi bi-question-circle"></i> Not understood: “${esc(t.ignored.join(' '))}”</div>` : ''}
      ${acts}
    </div>`;
}

function renderTranscript(call) {
  const el = $('#vdTranscript');
  if (!call || !call.turns.length) {
    el.innerHTML = `<div class="empty-pane"><i class="bi bi-soundwave"></i><p><b>Start the call.</b> Pick who is speaking and hold the mic, or play the demo lines below (1 → 10 follow the spec).</p></div>`;
    return;
  }
  el.innerHTML = call.turns.map(t => turnHtml(t, !call.ended)).join('');
  requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
}

function renderHistory() {
  const s = S();
  const v = vendorId();
  const calls = s.calls.filter(c => c.vendorId === v).sort((a, b) => b.ts - a.ts);
  const pos = s.pos.filter(p => p.vendorId === v).sort((a, b) => b.createdTs - a.createdTs);
  $('#vtab-history').innerHTML = `
    <div class="hist">
      <h4>Purchase orders <span class="muted">(${pos.length})</span></h4>
      <table class="data compact"><thead><tr><th>PO</th><th>Date</th><th>Status</th><th>Version</th><th class="r">Value</th><th></th></tr></thead><tbody>
      ${pos.map(p => `<tr><td><b>${p.id}</b></td><td>${dateTime(p.createdTs)}</td><td><span class="pill ${STATUS_CLASS[p.status]}">${p.status}</span></td><td>v${p.version || 0}${p.versions.length > 1 ? ` <small class="muted">(${p.versions.length} versions)</small>` : ''}</td><td class="r">${rupee(p.payable ?? poTotal(p))}</td><td><button class="mini" data-po="${p.id}">Open</button></td></tr>`).join('')}
      </tbody></table>
      <h4>Calls <span class="muted">(${calls.length}, never deleted)</span></h4>
      ${calls.length ? calls.map(c => `
        <details class="call-rec"><summary><b>${c.id}</b> · ${dateTime(c.ts)} · ${c.turns.length} lines${c.poId ? ` · ${c.poId}` : ''}${c.ended ? '' : ' · <span class="live-dot">live</span>'}</summary>
          <div class="transcript ro">${c.turns.map(t => turnHtml(t, false)).join('')}</div></details>`).join('') : '<p class="empty">No calls recorded yet. Past orders below came in before Lalia.</p>'}
    </div>`;
}

function renderRates() {
  const s = S();
  const v = vendorOf(vendorId());
  const rows = v.items.map(pid => {
    const p = prod(pid);
    if (!p) return '';
    const mine = lastPaid(s, pid, v.id);
    const all = rateTable(s, pid).filter(r => r.last);
    const best = all[0];
    const uq = usualQty(s, pid);
    const margin = mine ? Math.round((1 - mine.rate / p.price) * 100) : null;
    const cheaper = best && mine && best.vendor.id !== v.id && best.last.rate < mine.rate;
    return `<tr class="${cheaper ? 'row-low' : ''}">
      <td><strong>${esc(p.name)}</strong> <span class="ta">${esc(p.ta)}</span></td>
      <td class="r">${mine ? `${rupee(mine.rate)}<small class="muted"> · ${new Date(mine.ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</small>` : '—'}</td>
      <td>${all.length > 1 ? all.map(r => `<span class="rate-chip ${r.vendor.id === v.id ? 'me' : ''}">${esc(r.vendor.name.split(' ')[0])} ${rupee(r.last.rate)}</span>`).join(' ') : '<span class="muted">only this vendor</span>'}${cheaper ? ' <span class="warn-chip soft">cheaper elsewhere</span>' : ''}</td>
      <td class="r">${uq ? fmtQty(uq, p.unit) : '—'}</td>
      <td class="r">${rupee(p.price)}</td>
      <td class="r">${margin != null ? `${margin}%` : '—'}</td>
    </tr>`;
  }).join('');
  $('#vtab-rates').innerHTML = `
    <div class="hist">
      <h4>Rates from ${esc(v.name)}, compared across vendors</h4>
      <div class="table-scroll"><table class="data compact"><thead><tr><th>Item</th><th class="r">Last paid here</th><th>All vendors (last paid)</th><th class="r">Usual qty</th><th class="r">You sell at</th><th class="r">Margin</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="muted small">Lalia uses the last paid rate and usual quantity to question rates 20% above last time and quantities 10× the usual.</p>
    </div>`;
}

const LEVEL = { sure: 'Sure', check: 'Check', unclear: 'Unclear' };

function ladderHtml(l) {
  if (!l.ladder?.length) return '';
  return `<div class="pl-ladder">${l.ladder.map((x, i) => `${i ? '<i class="bi bi-arrow-right-short"></i>' : ''}<span class="lad ${x.kind === 'ask' ? 'ask' : x.kind === 'dispute' ? 'x' : x.rate === l.rate && i === l.ladder.map(y => y.rate).lastIndexOf(l.rate) ? 'active' : 'past'}" title="${esc(x.by)} · ${x.kind} · ${clock(x.ts)}">${rupee(x.rate)}${x.kind === 'ask' ? '?' : ''}</span>`).join('')}</div>`;
}

function lineRow(po, l, call, locked) {
  const s = S();
  const p = l.productId ? prod(l.productId) : null;
  const level = locked ? 'sure' : ve.levelOf(l, call);
  const changed = !locked && po.lastTurnTs && l.changedTs >= po.lastTurnTs;
  const lp = p ? (lastPaid(s, p.id, po.vendorId) || lastPaid(s, p.id)) : null;
  const notes = [...(l.notes || []), ...(l.checks || [])];
  return `
    <tr class="lv-${level} ${changed ? 'changed' : ''} ${l.dispute ? 'disputed' : ''}">
      <td class="dotc"><span class="dot ${level}" title="${LEVEL[level]}"></span></td>
      <td>
        <div class="li-name">${l.raw && p && l.raw !== p.name.toLowerCase() ? `<span class="li-local">${esc(l.raw)}</span><i class="bi bi-arrow-right-short"></i>` : ''}<strong>${p ? esc(p.name) : `“${esc(l.raw)}”`}</strong>${p ? ` <span class="ta">${esc(p.ta)}</span>` : ` <span class="warn-chip">${l.status === 'clarify' ? 'which item?' : 'not understood'}</span>`}</div>
        ${notes.length && !locked ? `<div class="li-notes">${notes.map(n => `<span>${esc(n)}</span>`).join('')}</div>` : ''}
        ${l.dispute ? `<div class="li-dispute"><i class="bi bi-exclamation-triangle-fill"></i> Vendor: ${l.dispute.field === 'rate' ? `${rupee(l.dispute.from)} → ${rupee(l.dispute.to)}` : l.dispute.field === 'qty' ? `${fmtQty(l.dispute.from, l.unit)} → ${fmtQty(l.dispute.to, l.unit)}` : 'not available'}</div>` : ''}
      </td>
      <td class="r nowrap">${l.qty != null ? fmtQty(l.qty, l.unit || p?.unit) : '<span class="warn-text">qty?</span>'}</td>
      <td class="r">
        ${l.rate != null ? `<b>${rupee(l.rate)}</b>` : '<span class="warn-text">rate?</span>'}${l.ask != null ? ` <span class="ask-chip">asked ${rupee(l.ask)}</span>` : ''}
        ${lp && !locked ? `<small class="muted d-block">last ${rupee(lp.rate)} · ${new Date(lp.ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</small>` : ''}
        ${!locked ? ladderHtml(l) : ''}
      </td>
      <td class="r nowrap">${l.rate != null && l.qty != null ? rupee(lineTotal(l)) : '—'}</td>
    </tr>`;
}

function renderPO(po, call) {
  const el = $('#vdPO');
  const s = S();
  if (!po) {
    el.innerHTML = `<div class="empty-pane"><i class="bi bi-file-earmark-plus"></i><p><b>No purchase order yet.</b><br />Say the vendor and items, like “Murugan Traders, 50 kilo vengayam, 25 kilo urulai, rate enna?”</p></div>`;
    return;
  }
  const v = vendorOf(po.vendorId);
  const L = s.settings.lang;
  const old = viewVersion && viewVersion !== po.version ? po.versions.find(x => x.v === viewVersion) : null;
  const lines = old ? old.lines : liveLines(po);
  const removed = old ? [] : po.lines.filter(l => l.removed);
  const total = old ? old.total : poTotal(po);
  const draft = ['Draft', 'Revising'].includes(po.status) && !old;
  const locked = !draft;
  const callLive = ve.currentCall(po.vendorId);
  const blockers = draft ? ve.confirmBlockers(po, callLive) : [];
  const nextV = (po.version || 0) + 1;

  const banner = old ? `<div class="banner muted-b"><i class="bi bi-clock-history"></i> Viewing v${old.v} (locked ${dateTime(old.ts)}${old.v < po.version ? ', superseded' : ''}). <button class="link" data-version="">Back to current</button></div>`
    : po.status === 'Revising' ? `<div class="banner amber"><i class="bi bi-pencil-square"></i> Changing confirmed v${po.version}: this becomes <b>v${nextV}</b>. Changed lines are highlighted. Say “confirm” to lock and re-notify ${esc(v.name)}.</div>`
    : po.status === 'Disputed' ? `<div class="banner red"><i class="bi bi-exclamation-octagon"></i> ${esc(v.name)} disputed ${po.lines.filter(l => l.dispute).length} line(s). Only those lines are open; answer in the call.</div>`
    : po.status === 'Confirmed' ? `<div class="banner blue"><i class="bi bi-hourglass-split"></i> v${po.version} sent to ${esc(v.name)} ${timeAgo(po.ack.ts)}. Waiting for acknowledgement.</div>`
    : po.status === 'Acknowledged' ? `<div class="banner green"><i class="bi bi-check2-circle"></i> ${esc(v.name)} acknowledged v${po.version} ${timeAgo(po.ack.ts)}${po.ack.text ? `: “${esc(po.ack.text)}”` : ''}. Delivery ${ve.deliveryText(po.delivery) || 'not set'}.</div>`
    : po.status === 'Received' ? `<div class="banner green"><i class="bi bi-box-seam"></i> Received ${dateTime(po.receivedTs)} · payable ${rupee(po.payable)}.</div>`
    : po.status === 'Cancelled' ? '<div class="banner muted-b">Cancelled draft.</div>' : '';

  const levels = draft ? liveLines(po).map(l => ve.levelOf(l, callLive)) : [];
  const legend = draft ? `<div class="legend"><span><span class="dot sure"></span> sure ${levels.filter(x => x === 'sure').length}</span><span><span class="dot check"></span> check ${levels.filter(x => x === 'check').length}</span><span><span class="dot unclear"></span> unclear ${levels.filter(x => x === 'unclear').length}</span></div>` : '';

  const actions = draft
    ? `<button class="btn-ghost sm" data-vd="readback"><i class="bi bi-volume-up"></i> Read back</button>
       <button class="btn-ghost sm danger" data-vd="discard">${po.version ? 'Discard changes' : 'Cancel draft'}</button>
       <button class="btn-primary" data-vd="confirm" ${blockers.length ? 'disabled' : ''} title="${esc(blockers.join('; '))}"><i class="bi bi-lock-fill"></i> Confirm &amp; lock v${nextV}</button>`
    : `<button class="btn-ghost sm" data-vd="po-pdf"><i class="bi bi-file-earmark-pdf"></i> PO PDF v${old ? old.v : po.version}</button>
       ${['Confirmed', 'Acknowledged'].includes(po.status) && !old && (!po.grn || po.grn.posted) ? '<button class="btn-primary sm" data-vd="grn-start"><i class="bi bi-box-arrow-in-down"></i> Record delivery</button>' : ''}`;

  el.innerHTML = `
    <header class="po-head">
      <div>
        <p class="eyebrow">${old ? 'Locked version' : po.status === 'Draft' ? 'Draft purchase order' : 'Purchase order'}</p>
        <h2>${po.id} <span class="pill ${STATUS_CLASS[po.status]}">${po.status}</span> ${po.version ? `<span class="vbadge">v${old ? old.v : po.version}</span>` : ''}</h2>
        <p class="muted">${esc(v.name)} · opened ${dateTime(po.createdTs)}${po.delivery ? ` · <i class="bi bi-truck"></i> ${ve.deliveryText(po.delivery)}` : ''}</p>
      </div>
      ${po.versions.length ? `<div class="versions" role="group" aria-label="Versions">${po.versions.map(x => `<button class="vchip ${(old ? old.v : po.version) === x.v && !draft ? 'on' : ''}" data-version="${x.v}" title="${esc(x.reason)} · ${rupee(x.total)}">v${x.v}</button>`).join('')}${draft && po.version ? `<span class="vchip draft">v${nextV} draft</span>` : ''}</div>` : ''}
    </header>
    ${banner}
    ${legend}
    <div class="table-scroll">
      <table class="po-table">
        <thead><tr><th></th><th>Item</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Total</th></tr></thead>
        <tbody>${lines.length ? lines.map(l => lineRow(po, old ? { ...l, notes: [], checks: [], ladder: [] } : l, callLive, locked)).join('') : '<tr><td colspan="5" class="empty">No items yet</td></tr>'}</tbody>
      </table>
    </div>
    ${removed.length ? `<p class="removed"><i class="bi bi-dash-circle"></i> Removed: ${removed.map(l => `<s>${esc(l.productId ? prod(l.productId).name : l.raw)} ${l.qty != null ? fmtQty(l.qty, l.unit) : ''}</s>`).join(', ')}</p>` : ''}
    <div class="po-total">
      <div><span>Total</span><strong>${rupee(total)}</strong>
        <button class="say-btn" data-say-po="${po.id}" data-say-amount="${total}" data-say-label="total" title="Speak amount" aria-label="Speak amount"><i class="bi bi-volume-up-fill"></i></button></div>
      <p class="words">${esc(amountWords(total, L))}</p>
    </div>
    ${blockers.length ? `<p class="blockers"><i class="bi bi-shield-exclamation"></i> Before confirming: ${esc(blockers.join('; '))}.</p>` : ''}
    <div class="po-actions">${actions}</div>
    <div class="seg-tabs sub">
      <button class="seg-tab ${poTab === 'log' ? 'active' : ''}" data-potab="log"><i class="bi bi-list-check"></i> Change log <span class="count">${po.log.length}</span></button>
      <button class="seg-tab ${poTab === 'messages' ? 'active' : ''}" data-potab="messages"><i class="bi bi-whatsapp"></i> Vendor messages <span class="count">${po.messages.length}</span></button>
      <button class="seg-tab ${poTab === 'delivery' ? 'active' : ''}" data-potab="delivery"><i class="bi bi-box-seam"></i> Delivery check</button>
    </div>
    <div class="po-sub">${poTab === 'log' ? logHtml(po) : poTab === 'messages' ? messagesHtml(po) : deliveryHtml(po)}</div>`;
}

const FIELD = { qty: 'Quantity', rate: 'Rate', added: 'Added', removed: 'Removed', item: 'Item', delivery: 'Delivery', locked: 'Locked', acknowledged: 'Acknowledged', dispute: 'Vendor dispute', 'rate-checked': 'Rate checked', received: 'Received', cancelled: 'Cancelled', 'revision-dropped': 'Changes discarded' };
function fmtVal(e, v) {
  if (v == null || v === '') return '—';
  if (e.field === 'rate' || e.field === 'rate-checked') return rupee(v);
  if (e.field === 'qty') { const l = selectedPO()?.lines.find(x => x.lid === e.lid); return l ? fmtQty(v, l.unit) : v; }
  return esc(v);
}
function logHtml(po) {
  if (!po.log.length) return '<p class="empty">Every change will be listed here, with who made it and how.</p>';
  return `<table class="data compact log"><thead><tr><th>Time</th><th>By</th><th>Change</th><th>Old → new</th><th>Said</th></tr></thead><tbody>${[...po.log].reverse().map(e => `
    <tr><td class="nowrap">${clock(e.ts)}</td><td class="nowrap">${esc(e.by)} <span class="muted"><i class="bi bi-${(VIA[e.via] || ['dot'])[0]}"></i> ${(VIA[e.via] || ['', e.via])[1]}</span></td>
    <td>${FIELD[e.field] || esc(e.field)}${e.item ? ` · <b>${esc(e.item)}</b>` : ''}</td>
    <td class="nowrap">${e.from != null || e.to != null ? `<s class="muted">${fmtVal(e, e.from)}</s> → <b>${fmtVal(e, e.to)}</b>` : ''}</td>
    <td class="said">${e.text ? `“${esc(e.text)}”` : ''}</td></tr>`).join('')}</tbody></table>`;
}

function messagesHtml(po) {
  const v = vendorOf(po.vendorId);
  const msgs = po.messages.map(m => `
    <div class="wa ${m.from === 'Shop' ? 'out' : 'in'}">
      <div class="wa-head">${m.from === 'Shop' ? `<i class="bi bi-shop"></i> Vel Mart → ${esc(v.name)}` : `${v.avatar} ${esc(v.name)}`} · ${clock(m.ts)}${m.kind === 'revision' ? ' · <b>REVISED</b>' : ''}</div>
      ${m.say ? `<button class="wa-voice" data-play-msg="${m.id}"><i class="bi bi-play-fill"></i> Tamil voice note</button>` : m.via === 'mic' ? `<button class="wa-voice" data-play-msg="${m.id}"><i class="bi bi-play-fill"></i> voice note</button>` : ''}
      <div class="wa-text">${esc(m.text).replace(/\n/g, '<br />')}</div>
      ${m.v ? `<button class="doc-chip" data-vcmd="pdf:${po.id}"><i class="bi bi-file-earmark-pdf-fill"></i> ${po.id}-v${m.v}.pdf</button>` : ''}
    </div>`).join('');
  const canReply = ['Confirmed', 'Acknowledged', 'Disputed', 'Revising'].includes(po.status);
  return `
    <div class="wa-thread">${msgs || '<p class="empty">The confirmation goes to the vendor (text + Tamil voice) when you confirm the order.</p>'}</div>
    ${canReply ? `
      <form id="vdReplyForm" class="rec-form small" autocomplete="off">
        <input id="vdReplyText" type="text" placeholder="Vendor's reply (simulate WhatsApp)…" aria-label="Vendor reply" />
        <button type="submit" class="send-btn" aria-label="Add reply"><i class="bi bi-send-fill"></i></button>
        <button type="button" class="mini mic" data-vd="reply-mic" title="Record the vendor's voice reply" aria-label="Record vendor reply"><i class="wi-whisper" aria-hidden="true"></i></button>
      </form>
      <div class="chips">${['OK, anuppuren', 'Inji 120 illa, 130', 'Vengayam 40 kilo illa, 35 dhaan irukku'].map(t => `<button class="chip btn-chip" data-vreply="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}`;
}

function deliveryHtml(po) {
  const s = S();
  if (!po.grn) {
    return ['Confirmed', 'Acknowledged'].includes(po.status)
      ? `<div class="empty-pane sm"><p>When the goods arrive, start the check and let staff say what came.</p><button class="btn-primary sm" data-vd="grn-start"><i class="bi bi-box-arrow-in-down"></i> Start delivery check</button></div>`
      : '<p class="empty">Delivery is checked after the order is confirmed.</p>';
  }
  const g = po.grn;
  const rep = ve.grnReport(po);
  const posted = g.posted;
  const rows = rep.rows.map(r => {
    const p = prod(r.l.productId);
    const inp = (kind, field, val, step = '0.25') => posted ? (val ?? '—') : `<input class="num" type="number" min="0" step="${step}" value="${val ?? ''}" data-grn="${kind}:${r.l.lid}:${field}" aria-label="${field} ${esc(p?.name || '')}" />`;
    return `
      <tr class="${r.state !== 'set' ? 'lv-check' : r.issues.length ? 'lv-unclear' : 'lv-sure'}">
        <td><strong>${esc(p?.name || r.l.raw)}</strong>${r.state !== 'set' && !posted ? `<div class="mini-acts"><button class="mini" data-vd="grn-full" data-lid="${r.l.lid}">All arrived</button><button class="mini" data-vd="grn-none" data-lid="${r.l.lid}">Not received</button></div>` : ''}</td>
        <td class="r nowrap">${fmtQty(r.l.qty, r.l.unit)}<small class="d-block muted">@ ${rupee(r.l.rate)}</small></td>
        <td class="r">${inp('line', 'received', r.received)}</td>
        <td class="r">${inp('line', 'damaged', r.damaged || 0)}</td>
        <td class="r">${inp('bill', 'qty', r.billQty)}</td>
        <td class="r">${inp('bill', 'rate', r.billRate, '0.5')}</td>
        <td class="issues">${r.state !== 'set' ? '<span class="muted">not checked yet</span>' : r.issues.length ? r.issues.map(i => `<span class="issue-chip">${esc(i)}</span>`).join('') : '<span class="ok-chip"><i class="bi bi-check2"></i> matches</span>'}</td>
      </tr>`;
  }).join('');
  return `
    <div class="grn">
      <div class="grn-head"><b>${g.id}</b> · against ${po.id} v${po.version}${posted ? ` · posted ${dateTime(g.postedTs)}` : ''}</div>
      ${!posted ? `
        <form id="vdGrnForm" class="rec-form small" autocomplete="off">
          <input id="vdGrnText" type="text" placeholder="What arrived? e.g. “vengayam 38 kilo dhaan vandhuchu”" aria-label="What arrived" />
          <button type="submit" class="send-btn" aria-label="Add"><i class="bi bi-send-fill"></i></button>
          <button type="button" class="mini mic" data-vd="grn-mic" title="Speak what arrived" aria-label="Speak what arrived"><i class="wi-whisper" aria-hidden="true"></i></button>
        </form>
        <div class="chips">${['Vengayam 38 kilo dhaan vandhuchu, oru moota azhugi', 'Inji full-a vandhuchu', 'Bill la vengayam 28'].map(t => `<button class="chip btn-chip" data-vgrn="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
      ${g.turns.length ? `<div class="grn-turns">${g.turns.slice(-4).map(t => `<div class="gt gt-${t.speaker.toLowerCase()}"><b>${t.speaker}</b> ${t.speaker === 'Lalia' ? esc(t.text) : `“${esc(t.text)}”`} <button class="tt-play" data-play-turn="${t.id}" aria-label="Play"><i class="bi bi-volume-up"></i></button></div>`).join('')}</div>` : ''}
      <div class="table-scroll"><table class="data compact grn-table">
        <thead><tr><th>Item</th><th class="r">Ordered</th><th class="r">Received</th><th class="r">Damaged</th><th class="r">Billed qty</th><th class="r">Bill rate</th><th>Check</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <div class="grn-sum">
        <div><span>Vendor bill</span><b>${rupee(rep.billed)}</b></div>
        <div><span>Payable at agreed rates</span><b>${rupee(rep.payable)}</b></div>
        <div class="${rep.creditNote ? 'cn' : ''}"><span>Credit note to claim</span><b>${rupee(rep.creditNote)}</b></div>
      </div>
      <div class="po-actions">
        ${posted
          ? '<button class="btn-ghost sm" data-vd="grn-pdf"><i class="bi bi-file-earmark-pdf"></i> GRN PDF</button><button class="btn-ghost sm" data-vd="mismatch-pdf"><i class="bi bi-file-earmark-diff"></i> Mismatch report &amp; credit note</button>'
          : `<button class="btn-ghost sm" data-vd="mismatch-pdf"><i class="bi bi-file-earmark-diff"></i> Mismatch report</button><button class="btn-primary" data-vd="grn-post" ${rep.complete ? '' : 'disabled'}><i class="bi bi-check2-all"></i> Post GRN · update stock &amp; payable</button>`}
      </div>
    </div>`;
}

// Read out Lalia's new lines (unless muted).
function speakPending(call, po) {
  const s = S();
  const turns = [...(call?.turns || []), ...(po?.grn?.turns || [])].filter(t => t.speaker === 'Lalia' && t.spoken === false);
  if (!turns.length) return;
  if (!s.settings.muted && !firstRender) turns.forEach(t => voice.speak(t.say || t.text, { lang: t.lang || 'en', alt: t.sayAlt }));
  store.quiet(() => turns.forEach(t => { t.spoken = true; }));
}
