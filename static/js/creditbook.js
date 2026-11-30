// creditbook.js — Credit Book: customer kadan and vendor payables.
//
// Every entry keeps the words that created it (the "voice proof"): the customer's
// "kadan-la ezhudhunga", the staff's delivery check, or the shopkeeper's
// "Murugan Traders-ku rendaayiram kuduthachu". Spoken payments are read back and
// posted only after an explicit confirm.

import * as store from './store.js';
import * as ve from './vendor-engine.js';
import * as voice from './voice.js';
import { balanceInfo, runningBalance } from './purchasing.js';
import { amountWords } from './amounts.js';
import { $, esc, rupee, dateTime, toast, DAY } from './utils.js';

const S = () => store.get();
const DEMOS = [
  'Murugan Traders-ku rendaayiram UPI-la kuduthachu',
  'Lakshmi paati 500 kuduthanga',
  'Sri Murugan Hostel 5000 UPI la anuppinaanga',
  'Annapoorna mess 1200 kadan',
  'Balaji ku 10000 cheque kuduthen',
];
const TYPE = {
  purchase: ['Bill', 'debit'], payment: ['Paid', 'credit'], 'credit-note': ['Credit note', 'credit'],
  sale: ['Kadan sale', 'debit'], receipt: ['Received', 'credit'],
};

let sel = { party: 'customer', id: 'hostel' };
let proposal = null;
let mic = null;
let sigs = {};
const memo = (k, sig, fn) => { if (sigs[k] === sig) return; sigs[k] = sig; fn(); };
const partyOf = (party, id) => (party === 'vendor' ? S().suppliers.find(v => v.id === id) : S().customers.find(c => c.id === id)) || { name: id, avatar: '👤' };
const day = ts => new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

export function init() {
  $('#cbDemos').innerHTML = DEMOS.map(t => `<button class="chip btn-chip" data-cb-demo="${esc(t)}"><i class="bi bi-play-circle"></i> ${esc(t)}</button>`).join('');
  $('#cbForm').addEventListener('submit', e => { e.preventDefault(); const t = $('#cbText').value.trim(); if (t) propose(t, 'text'); });
  $('#cbMic').addEventListener('click', toggleMic);
  document.addEventListener('click', onClick);
  $('#creditView').addEventListener('submit', onSubmit);
}

function propose(text, via, audioUrl = null) {
  const p = ve.parseLedgerSpeech(text);
  proposal = { text, via, audioUrl, ...p };
  $('#cbText').value = text;
  if (!p.error) {
    sel = { party: p.party, id: p.partyId };
    const L = S().settings.lang;
    const who = partyOf(p.party, p.partyId).name;
    const words = amountWords(p.amount, L);
    const msg = { en: `${describe(p)} ${words}. ${who}. Confirm?`, tanglish: `${who}, ${words}. Confirm pannattuma?`, ta: `${who}, ${words}. உறுதி செய்யட்டுமா?` }[L];
    voice.stopSpeaking();
    voice.speak(msg, { lang: L, alt: L === 'ta' ? `${who}, ${amountWords(p.amount, 'tanglish')}. Confirm pannattuma?` : null });
  }
  render(true);
}

const describe = p => ({ payment: 'Payment to vendor', receipt: 'Payment received', sale: 'Credit (kadan) sale' }[p.type] || 'Entry');

function toggleMic() {
  const btn = $('#cbMic');
  if (mic) { mic.stop(); return; }
  if (!voice.canListen) { toast('Voice input needs Chrome or Edge. Type it, or use the examples.'); return; }
  voice.stopSpeaking();
  btn.classList.add('recording');
  mic = voice.listen({
    lang: S().settings.asrLang,
    onInterim: t => { $('#cbText').value = t; },
    onFinal: (t, meta) => { mic = null; btn.classList.remove('recording'); if (t) propose(t, 'mic', meta.audioUrl); else toast("Didn't catch that."); },
    onError: err => toast(voice.micError(err)),
  });
}

function onClick(e) {
  if (!e.target.closest('#creditView')) return;
  const el = e.target.closest('[data-cb-demo],[data-party],[data-cb],[data-proof]');
  if (!el) return;
  if (el.dataset.cbDemo) { propose(el.dataset.cbDemo, 'demo'); return; }
  if (el.dataset.party) { const [party, id] = el.dataset.party.split(':'); sel = { party, id }; render(true); return; }
  if (el.dataset.proof) {
    const en = S().ledger.find(x => x.id === el.dataset.proof);
    if (en?.proof) { voice.stopSpeaking(); voice.replay(en.id, en.proof.text); }
    return;
  }
  switch (el.dataset.cb) {
    case 'post': {
      if (!proposal || proposal.error) return;
      const { party, partyId, amount, method, type, text, via, audioUrl } = proposal;
      const id = 'LG-' + ((S().seq.ledger || 0) + 1);
      ve.postLedger({ party, partyId, amount, method, type, note: `${describe(proposal)} · ${method}` }, { text, via });
      if (audioUrl) voice.attachRecording(id, audioUrl);
      toast(`${describe(proposal)} ${rupee(amount)} posted for ${partyOf(party, partyId).name}`);
      proposal = null;
      $('#cbText').value = '';
      render(true);
      return;
    }
    case 'cancel': proposal = null; $('#cbText').value = ''; render(true); return;
    case 'hear': {
      if (!proposal || proposal.error) return;
      const L = S().settings.lang;
      voice.speak(amountWords(proposal.amount, L), { lang: L, alt: L === 'ta' ? amountWords(proposal.amount, 'tanglish') : null });
    }
  }
}

function onSubmit(e) {
  if (e.target.id !== 'cbManual') return;
  e.preventDefault();
  const f = e.target;
  const amount = Number(f.amount.value);
  if (!(amount > 0)) { toast('Enter an amount'); return; }
  const type = sel.party === 'vendor' ? 'payment' : f.kind.value;
  const who = partyOf(sel.party, sel.id).name;
  if (!confirm(`${type === 'payment' ? 'Pay' : type === 'sale' ? 'Add kadan of' : 'Receive'} ${rupee(amount)} ${type === 'payment' ? 'to' : type === 'sale' ? 'for' : 'from'} ${who} (${f.method.value})?`)) return;
  ve.postLedger({ party: sel.party, partyId: sel.id, amount, method: f.method.value, type, note: f.note.value || `${type === 'payment' ? 'Paid' : type === 'sale' ? 'Kadan' : 'Received'} · ${f.method.value}` },
    { text: `Entered on screen: ${f.note.value || ''}`.trim(), via: 'tap' });
  f.reset();
  toast('Posted');
}

// ── Render ──────────────────────────────────────────────────
export function render(force = false) {
  if (!$('#creditView')) return;
  if (force) sigs = {};
  const s = S();
  const minute = Math.floor(Date.now() / 3600000);
  const sig = JSON.stringify([s.ledger.length, s.ledger[s.ledger.length - 1]?.id, minute]);
  memo('stats', sig, renderStats);
  memo('lists', sig + JSON.stringify(sel), renderLists);
  memo('proposal', JSON.stringify([proposal, s.settings.lang]), renderProposal);
  memo('ledger', sig + JSON.stringify(sel), renderLedger);
}

function renderStats() {
  const s = S();
  const cust = s.customers.map(c => balanceInfo(s, 'customer', c.id));
  const vend = s.suppliers.map(v => balanceInfo(s, 'vendor', v.id));
  const soon = Date.now() + 7 * DAY;
  const dueSoon = s.suppliers.flatMap(v => balanceInfo(s, 'vendor', v.id).open).filter(e => e.due && e.due >= Date.now() && e.due <= soon).reduce((a, e) => a + e.left, 0);
  const sum = (arr, k) => arr.reduce((a, b) => a + b[k], 0);
  $('#cbStats').innerHTML = `
    <div class="stat"><span class="stat-ic saffron"><i class="bi bi-people"></i></span><div><p>Customer kadan</p><strong>${rupee(sum(cust, 'balance'))}</strong><small>${cust.filter(c => c.balance > 0).length} customers</small></div></div>
    <div class="stat ${sum(cust, 'overdue') ? 'alert' : ''}"><span class="stat-ic red"><i class="bi bi-alarm"></i></span><div><p>Customer overdue</p><strong>${rupee(sum(cust, 'overdue'))}</strong></div></div>
    <div class="stat"><span class="stat-ic blue"><i class="bi bi-truck"></i></span><div><p>Vendor payables</p><strong>${rupee(sum(vend, 'balance'))}</strong></div></div>
    <div class="stat"><span class="stat-ic amber"><i class="bi bi-calendar-week"></i></span><div><p>Payables due in 7 days</p><strong>${rupee(dueSoon)}</strong></div></div>
    <div class="stat ${sum(vend, 'overdue') ? 'warn' : ''}"><span class="stat-ic violet"><i class="bi bi-exclamation-circle"></i></span><div><p>Payables overdue</p><strong>${rupee(sum(vend, 'overdue'))}</strong></div></div>`;
}

function partyRow(party, x) {
  const b = balanceInfo(S(), party, x.id);
  const on = sel.party === party && sel.id === x.id;
  return `
    <button class="party ${on ? 'on' : ''}" data-party="${party}:${x.id}">
      <span class="pa-av">${x.avatar}</span>
      <span class="pa-body"><strong>${esc(x.name)}</strong><small>${b.nextDue ? `next due ${day(b.nextDue)}` : b.balance ? '' : 'settled'}</small></span>
      <span class="pa-amt"><b>${rupee(b.balance)}</b>${b.overdue ? `<span class="over-chip">${rupee(b.overdue)} overdue</span>` : ''}</span>
    </button>`;
}

function renderLists() {
  const s = S();
  $('#cbCustomers').innerHTML = s.customers.map(c => partyRow('customer', c)).join('');
  $('#cbVendors').innerHTML = s.suppliers.map(v => partyRow('vendor', v)).join('');
}

function renderProposal() {
  const el = $('#cbProposal');
  if (!proposal) { el.innerHTML = ''; return; }
  if (proposal.error) {
    el.innerHTML = `<div class="proposal err"><i class="bi bi-question-circle"></i> <div><b>Heard:</b> “${esc(proposal.text)}”<br />${esc(proposal.error)}</div><button class="btn-ghost sm" data-cb="cancel">Clear</button></div>`;
    return;
  }
  const s = S();
  const L = s.settings.lang;
  const who = partyOf(proposal.party, proposal.partyId);
  const b = balanceInfo(s, proposal.party, proposal.partyId);
  const after = proposal.type === 'sale' ? b.balance + proposal.amount : b.balance - proposal.amount;
  el.innerHTML = `
    <div class="proposal">
      <div class="pr-main">
        <span class="pr-av">${who.avatar}</span>
        <div>
          <p class="eyebrow">${describe(proposal)} · ${proposal.method}</p>
          <h3>${rupee(proposal.amount)} <span class="muted">${proposal.type === 'payment' ? 'to' : proposal.type === 'sale' ? 'for' : 'from'} ${esc(who.name)}</span></h3>
          <p class="words">${esc(amountWords(proposal.amount, L))}</p>
          <p class="muted small">Heard: “${esc(proposal.text)}” · balance ${rupee(b.balance)} → <b>${rupee(after)}</b>${after < 0 ? ' (advance)' : ''}</p>
        </div>
      </div>
      <div class="pr-btns">
        <button class="mini" data-cb="hear"><i class="bi bi-volume-up-fill"></i> Hear it</button>
        <button class="btn-ghost sm" data-cb="cancel">Cancel</button>
        <button class="btn-primary" data-cb="post"><i class="bi bi-check2"></i> Confirm &amp; post</button>
      </div>
    </div>`;
}

function renderLedger() {
  const s = S();
  const who = partyOf(sel.party, sel.id);
  const b = balanceInfo(s, sel.party, sel.id);
  const rows = runningBalance(s, sel.party, sel.id).reverse();
  const openIds = new Set(b.open.map(e => e.id));
  const refCell = e => (e.ref?.startsWith('VM-') ? `<button class="link" data-open-bill="${e.ref}">${e.ref}</button>` : esc(e.ref || ''));
  $('#cbLedger').innerHTML = `
    <header class="led-head">
      <div class="ic-head"><span class="ic-av">${who.avatar}</span><div><p class="eyebrow">${sel.party === 'vendor' ? 'Vendor payable' : 'Customer kadan'}</p><h2>${esc(who.name)}</h2><small class="muted">${esc(who.kind || '')}${who.phone ? ` · ${esc(who.phone)}` : ''}</small></div></div>
      <div class="led-bal"><span>Balance</span><strong>${rupee(b.balance)}</strong>
        <button class="say-btn" data-say-amount="${b.balance}" title="Speak amount" aria-label="Speak amount"><i class="bi bi-volume-up-fill"></i></button>
        ${b.overdue ? `<span class="over-chip">${rupee(b.overdue)} overdue</span>` : b.nextDue ? `<small class="muted">next due ${day(b.nextDue)}</small>` : ''}</div>
    </header>
    <form id="cbManual" class="manual" autocomplete="off">
      ${sel.party === 'customer' ? '<select name="kind" aria-label="Entry type"><option value="receipt">Payment received</option><option value="sale">Kadan sale</option></select>' : '<span class="muted">Payment to vendor</span>'}
      <label class="amt sm"><span>₹</span><input name="amount" type="number" min="1" step="1" placeholder="Amount" aria-label="Amount" /></label>
      <select name="method" aria-label="Method"><option>Cash</option><option>UPI</option><option>Cheque</option></select>
      <input name="note" placeholder="Note (optional)" aria-label="Note" />
      <button class="btn-primary sm" type="submit">Post</button>
    </form>
    <div class="table-scroll"><table class="data compact ledger">
      <thead><tr><th>Date</th><th>Entry</th><th>Ref</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th><th>Due</th><th>Proof</th></tr></thead>
      <tbody>${rows.length ? rows.map(e => {
        const [label, side] = TYPE[e.type] || [e.type, 'debit'];
        const overdue = openIds.has(e.id) && e.due && e.due < Date.now();
        return `<tr class="${overdue ? 'row-out' : ''}">
          <td class="nowrap">${dateTime(e.ts)}</td>
          <td><span class="pill ${side === 'debit' ? 'countered' : 'accepted'}">${label}</span> <small class="muted">${esc(e.note || '')}</small></td>
          <td>${refCell(e)}</td>
          <td class="r">${side === 'debit' ? rupee(e.amount) : ''}</td>
          <td class="r">${side === 'credit' ? rupee(e.amount) : ''}</td>
          <td class="r"><b>${rupee(e.balance)}</b></td>
          <td class="nowrap">${e.due ? `${overdue ? '<b class="warn-text">' : ''}${day(e.due)}${overdue ? ' · overdue</b>' : openIds.has(e.id) ? '' : ' <span class="muted">· paid</span>'}` : ''}</td>
          <td>${e.proof ? `<button class="proof" data-proof="${e.id}" title="${esc(e.proof.text)}"><i class="bi bi-${e.proof.via === 'mic' ? 'mic-fill' : e.proof.via === 'tap' ? 'hand-index' : 'chat-quote'}"></i> “${esc(e.proof.text.length > 34 ? e.proof.text.slice(0, 32) + '…' : e.proof.text)}”</button>` : '<span class="muted">—</span>'}</td>
        </tr>`;
      }).join('') : '<tr><td colspan="8" class="empty">No entries</td></tr>'}</tbody>
    </table></div>`;
}
