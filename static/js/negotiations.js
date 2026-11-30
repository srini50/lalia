// negotiations.js — Vendor discussions & offers dashboard (third view).
//
// Left: thread list (open first, unread badges, waiting timers). Centre: the whole
// discussion with voice notes, offer cards and the price ladder, plus the vendor's
// reply tools. Right: who the customer (or supplier) is, to help decide.
// Every amount can be heard, and the vendor's spoken counter is read back for a
// double-check before it is sent.

import * as store from './store.js';
import * as engine from './engine.js';
import * as voice from './voice.js';
import * as dashboard from './dashboard.js';
import { T } from './i18n.js';
import { extractPct } from './discounts.js';
import { parseAmount, amountSpeech, amountWords } from './amounts.js';
import { stats, isOpen, limits, activeOffer, pctOff, floorRupee, guard, STATUSES } from './negotiation.js';
import { offerCardHtml, ladderHtml } from './offercard.js';
import { history } from './memory.js';
import * as stt from './stt.js';
import { $, $$, esc, rupee, fmtQty, dateTime, timeAgo, startOfToday, round, toast, DAY } from './utils.js';

const S = () => store.get();
const lbl = k => T('en', k);
const prod = id => S().products.find(p => p.id === id);
const party = t => (t.kind === 'supplier'
  ? S().suppliers.find(x => x.id === t.supplierId) || { name: t.supplierId, avatar: '🚚' }
  : S().customers.find(x => x.id === t.customerId) || { name: t.customerId, avatar: '👤' });

let tab = 'customer';
const selected = { customer: null, supplier: null };
let filter = 'All';
let query = '';
let sigs = {};
let mic = null;
let comp = fresh(null);

function fresh(tid) {
  return { tid, amount: '', transcript: '', audioUrl: null, pending: null, who: 'shop', unit: 'rate' };
}

const visible = () => !$('#negView').hidden;
function memo(key, sig, fn) { if (sigs[key] === sig) return; sigs[key] = sig; fn(); }

export function init() {
  $$('.ntab-btn').forEach(b => b.addEventListener('click', () => { tab = b.dataset.ntab; render(true); }));
  $('#negSearch').addEventListener('input', e => { query = e.target.value.trim().toLowerCase(); render(true); });
  $('#negView').addEventListener('click', onClick);
  $('#negView').addEventListener('input', onInput);
  $('#negView').addEventListener('change', onInput);
  $('#supplierForm').addEventListener('submit', saveSupplierThread);
  $('#supplierDialog').addEventListener('click', e => {
    if (e.target.closest('[data-sup-mic]')) supplierDialogMic(e.target.closest('[data-sup-mic]'));
  });
  setInterval(tickTimers, 1000);
  // /negotiations#NG-104 opens that thread (links from other pages).
  const fromHash = () => { const id = decodeURIComponent(location.hash.slice(1)); if (id) open(id); };
  fromHash();
  window.addEventListener('hashchange', () => { fromHash(); render(true); });
}

/** Open a thread from elsewhere (e.g. the shop dashboard). */
export function open(tid) {
  const t = store.thread(tid);
  if (!t) return;
  tab = t.kind;
  selected[tab] = tid;
  filter = 'All';
}

export function waitingCount() { return stats(S()).waiting; }

// ── Rendering ───────────────────────────────────────────────
export function render(force = false) {
  if (!visible()) return;
  if (force) sigs = {};
  $$('.ntab-btn').forEach(b => b.classList.toggle('active', b.dataset.ntab === tab));
  $('#newSupplierBtn').hidden = tab !== 'supplier';
  renderStats();
  const list = threads();
  if (!list.some(t => t.id === selected[tab])) selected[tab] = list[0]?.id || null;
  renderList(list);
  const t = selected[tab] ? store.thread(selected[tab]) : null;
  if (comp.tid !== (t?.id || null)) { stopMic(); comp = fresh(t?.id || null); }
  renderThread(t);
  renderInfo(t);
  if (t && t.unread) engine.markRead(t.id);
}

function renderStats() {
  const st = stats(S());
  memo('stats', JSON.stringify(st), () => {
    $('#negStats').innerHTML = `
      <div class="stat"><span class="stat-ic violet"><i class="bi bi-chat-dots"></i></span><div><p>Open negotiations</p><strong>${st.open}</strong></div></div>
      <div class="stat ${st.waiting ? 'alert' : ''}"><span class="stat-ic red"><i class="bi bi-hourglass-split"></i></span><div><p>Waiting for you</p><strong>${st.waiting}</strong></div></div>
      <div class="stat"><span class="stat-ic green"><i class="bi bi-hand-thumbs-up"></i></span><div><p>Accepted today</p><strong>${st.acceptedToday}</strong></div></div>
      <div class="stat"><span class="stat-ic saffron"><i class="bi bi-percent"></i></span><div><p>Avg discount</p><strong>${st.avgPct}%</strong></div></div>
      <div class="stat"><span class="stat-ic amber"><i class="bi bi-currency-rupee"></i></span><div><p>Total discount given</p><strong>${rupee(st.given)}</strong></div></div>
      <div class="stat"><span class="stat-ic blue"><i class="bi bi-graph-up-arrow"></i></span><div><p>Conversion</p><strong>${st.conversion}%</strong><small>${st.acceptedOffers} of ${st.made} offers accepted</small></div></div>
      <div class="stat"><span class="stat-ic green"><i class="bi bi-truck"></i></span><div><p>Supplier talks</p><strong>${st.supplierOpen} open</strong><small>saved ${rupee(st.supplierSaved)} vs first quotes</small></div></div>`;
  });
}

const rank = t => (t.waitingSince && isOpen(t) ? 0 : t.status === 'Open' ? 1 : t.status === 'Countered' ? 2 : 3);

function haystack(t) {
  const p = party(t);
  const d = new Date(t.createdTs);
  const today = startOfToday();
  const day = t.createdTs >= today ? 'today' : t.createdTs >= today - DAY ? 'yesterday' : '';
  return [
    t.id, t.status, p.name, p.ta, day, dateTime(t.createdTs), d.toLocaleDateString('en-IN'), d.toLocaleDateString('en-IN', { month: 'long' }),
    ...t.lines.flatMap(l => { const pr = prod(l.productId); return pr ? [pr.name, pr.ta, ...pr.synonyms] : [l.name]; }),
    ...t.messages.map(m => m.text || ''), t.orderId || '',
  ].join(' ').toLowerCase();
}

function threads() {
  const all = S().threads.filter(t => t.kind === tab);
  const words = query.split(/\s+/).filter(Boolean);
  return all
    .filter(t => filter === 'All' || t.status === filter)
    .filter(t => !words.length || (h => words.every(w => h.includes(w)))(haystack(t)))
    .sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.waitingSince - b.waitingSince : b.updatedTs - a.updatedTs));
}

function itemsLabel(t) {
  if (t.lines.length === 1) { const l = t.lines[0]; return `${prod(l.productId)?.name.replace(/\s*\(.*?\)/, '') || l.name} · ${fmtQty(l.qty, l.unit)}`; }
  return `${t.lines.length} items · ${t.lines.map(l => prod(l.productId)?.name.replace(/\s*\(.*?\)/, '') || l.name).slice(0, 3).join(', ')}${t.lines.length > 3 ? '…' : ''}`;
}

function currentAmount(t) {
  const o = activeOffer(t) || t.offers.find(x => x.status === 'accepted') || t.offers[t.offers.length - 1];
  if (!o) return null;
  return t.kind === 'supplier' ? `${rupee(o.rate)}/${t.lines[0].unit}` : rupee(o.amount);
}

function renderList(list) {
  const all = S().threads.filter(t => t.kind === tab);
  const counts = Object.fromEntries(['All', ...STATUSES].map(s => [s, s === 'All' ? all.length : all.filter(t => t.status === s).length]));
  memo('filters', JSON.stringify([counts, filter]), () => {
    $('#negFilters').innerHTML = ['All', ...STATUSES].map(s =>
      `<button class="fchip ${filter === s ? 'on' : ''}" data-filter="${s}">${s} <b>${counts[s]}</b></button>`).join('');
  });
  const minute = Math.floor(Date.now() / 60000);
  memo('list', JSON.stringify([list.map(t => [t.id, t.status, t.unread, t.updatedTs, t.waitingSince, t.offers.length]), selected[tab], minute]), () => {
    $('#threadList').innerHTML = list.length ? list.map(t => {
      const p = party(t);
      const amt = currentAmount(t);
      return `
        <button class="th-item ${t.id === selected[tab] ? 'on' : ''} ${t.waitingSince && isOpen(t) ? 'waiting' : ''}" data-thread="${t.id}">
          <span class="th-av">${p.avatar}</span>
          <span class="th-body">
            <span class="th-top"><strong>${esc(p.name)}</strong><span class="muted">${timeAgo(t.updatedTs)}</span></span>
            <span class="th-prod">${esc(itemsLabel(t))}</span>
            <span class="th-bottom">
              <span class="pill ${t.status.toLowerCase()}">${t.status}</span>
              ${amt ? `<b>${amt}</b>` : ''}
              ${t.waitingSince && isOpen(t) ? `<span class="wait" data-wait="${t.waitingSince}" title="Waiting for your reply"></span>` : ''}
              ${t.unread ? `<span class="badge">${t.unread}</span>` : ''}
            </span>
          </span>
        </button>`;
    }).join('') : `<p class="empty">${query || filter !== 'All' ? 'No threads match' : 'No negotiations yet'}</p>`;
  });
  tickTimers();
}

// ── Thread (centre) ─────────────────────────────────────────
function bars(id) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return Array.from({ length: 22 }, () => { h = (h * 1103515245 + 12345) >>> 0; return `<i style="height:${30 + (h % 70)}%"></i>`; }).join('');
}

const WHO = {
  customer: (t, p) => [`${p.avatar} ${esc(p.name)}`, 'left tl-cust'],
  lalia: () => ['<i class="bi bi-stars"></i> Lalia (auto)', 'left tl-lalia'],
  vendor: () => ['<i class="bi bi-shop"></i> You (vendor)', 'right tl-vendor'],
  supplier: (t, p) => [`${p.avatar} ${esc(p.name)}`, 'left tl-cust'],
  shop: () => ['<i class="bi bi-shop"></i> You (shop)', 'right tl-vendor'],
};

function tmHtml(t, m) {
  if (m.kind === 'event') return `<div class="tl-event"><span>${esc(m.text)}</span><time>${dateTime(m.ts)}</time></div>`;
  const p = party(t);
  const [who, side] = (WHO[m.from] || WHO.lalia)(t, p);
  const o = m.offerId ? t.offers.find(x => x.id === m.offerId) : null;
  const isVoice = m.kind === 'voice';
  const label = isVoice ? 'voice note' : m.kind === 'tap' ? 'tapped' : o ? 'offer' : 'text';
  return `
    <div class="tl-row ${side.split(' ')[0]}">
      <div class="tl-bubble ${side.split(' ')[1]}">
        <div class="tl-who">${who} <span class="muted">· ${label}</span></div>
        ${isVoice ? `<div class="vn small"><button class="vn-play" data-play-tm="${m.id}" aria-label="Play voice note"><i class="bi bi-play-fill"></i></button><div class="vn-wave">${bars(m.id)}</div></div>` : ''}
        ${m.text ? `<div class="tl-text">${isVoice ? '“' : ''}${esc(m.text)}${isVoice ? '”' : ''}</div>` : ''}
        ${o ? offerCardHtml(t, o, { lbl, supplier: t.kind === 'supplier', ladder: false }) : ''}
        <time>${dateTime(m.ts)}</time>
      </div>
    </div>`;
}

function renderThread(t) {
  const pane = $('#threadPane');
  if (!t) {
    memo('thread', 'none', () => { pane.innerHTML = `<div class="empty-pane"><i class="bi bi-chat-square-dots"></i><p>Select a discussion on the left.</p></div>`; });
    return;
  }
  const minute = Math.floor(Date.now() / 60000);
  const focused = document.activeElement?.id;
  const caret = focused === 'negAmount' ? document.activeElement.selectionStart : null;
  memo('thread', JSON.stringify([t, comp, !!mic, minute, S().settings.lang]), () => {
    const p = party(t);
    const sup = t.kind === 'supplier';
    const lines = t.lines.map(l => `${esc(prod(l.productId)?.name || l.name)} <b>${fmtQty(l.qty, l.unit)}</b>${sup ? '' : ` × ${rupee(l.price)}`}`).join(' · ');
    pane.innerHTML = `
      <header class="th-head">
        <div class="th-head-main">
          <div class="th-id">${t.id} <span class="pill ${t.status.toLowerCase()}">${t.status}</span>
            ${t.waitingSince && isOpen(t) ? `<span class="wait big" data-wait="${t.waitingSince}"></span>` : ''}
            <span class="muted">opened ${dateTime(t.createdTs)}</span></div>
          <h2>${p.avatar} ${esc(p.name)}</h2>
          <p class="th-lines">${lines}${sup && t.delivery ? ` · delivery <b>${t.delivery}</b>` : ''}</p>
        </div>
        <div class="th-orig">
          <span>${sup ? 'First quote' : 'Original price'}</span>
          <strong>${rupee(t.original)}</strong>
          <button class="say-btn" data-say-amount="${t.original}" data-say-thread="${t.id}" title="Speak amount"><i class="bi bi-volume-up-fill"></i></button>
        </div>
      </header>
      <div class="th-ladder">${ladderHtml(t, { supplier: sup }) || '<span class="muted">No offers yet</span>'}</div>
      <div class="timeline" id="timeline">${t.messages.map(m => tmHtml(t, m)).join('')}</div>
      ${sup ? supplierBar(t) : customerBar(t)}`;
    const tl = $('#timeline');
    tl.scrollTop = tl.scrollHeight;
    updateHint(t);
    if (focused === 'negAmount') { const inp = $('#negAmount'); if (inp) { inp.focus(); if (caret != null) inp.setSelectionRange(caret, caret); } }
  });
}

function closedNote(t) {
  if (t.status === 'Accepted') {
    const o = t.offers.find(x => x.status === 'accepted');
    return `<div class="closed-note ok"><i class="bi bi-check-circle-fill"></i> Accepted at <b>${rupee(t.final)}</b>${o ? ` (${o.pct}% off, offered by ${o.by === 'lalia' ? 'Lalia' : o.by === 'vendor' ? 'you' : o.by})` : ''}.
      ${t.orderId ? `Order <b>${t.orderId}</b> <button class="mini" data-bill="${t.orderId}"><i class="bi bi-receipt"></i> View bill</button>` : t.kind === 'customer' ? 'Added to the customer’s order card.' : ''}
      <button class="mini" data-say-amount="${t.final}" data-say-thread="${t.id}" title="Speak amount"><i class="bi bi-volume-up-fill"></i></button></div>`;
  }
  return `<div class="closed-note"><i class="bi bi-archive"></i> ${t.status}${t.closedBy ? ` by ${t.closedBy === 'time' ? 'timeout' : t.closedBy}` : ''} · ${t.closedTs ? dateTime(t.closedTs) : ''}. Kept in history. You can still send a new offer below.</div>`;
}

function confirmStrip(t) {
  const amt = comp.pending;
  const sup = t.kind === 'supplier';
  const lim = sup ? null : limits(t, S().products);
  const cur = activeOffer(t);
  let body, warn = '', below = false;
  if (sup) {
    const qty = t.lines[0].qty, unit = t.lines[0].unit;
    body = `You said <strong>${rupee(amt)} per ${unit}</strong> (${rupee(round(amt * qty, 2))} for ${fmtQty(qty, unit)}). ${comp.who === 'supplier' ? 'Record this as the supplier’s quote?' : 'Send this counter to the supplier?'}`;
    const p = prod(t.lines[0].productId);
    if (p && amt >= p.price) warn = `<small class="warn">At or above your selling price ${rupee(p.price)}/${unit}, so there's no margin.</small>`;
  } else {
    below = amt < lim.floor;
    body = `You said <strong>${rupee(amt)}</strong>. Send this offer?<small>${pctOff(t.original, amt)}% off ${rupee(t.original)} · customer saves ${rupee(round(t.original - amt, 2))}</small>`;
    if (below) warn = `<small class="warn"><i class="bi bi-exclamation-triangle-fill"></i> Below your minimum price ${rupee(lim.floor)}. Lalia never offers this on her own. Send only if you're sure.</small>`;
    else if (cur && amt >= cur.amount) warn = `<small class="warn">Not lower than the current offer ${rupee(cur.amount)}.</small>`;
  }
  return `
    <div class="confirm-strip ${below ? 'danger' : ''}" role="alertdialog" aria-label="Confirm amount">
      <div class="cs-text"><i class="bi bi-shield-check"></i> <div>${body}${comp.transcript ? `<small>Heard: “${esc(comp.transcript)}”</small>` : ''}${warn}</div></div>
      <div class="cs-btns">
        <button class="mini" data-neg="hear"><i class="bi bi-volume-up-fill"></i> Hear it</button>
        <button class="btn-ghost sm" data-neg="change">Change</button>
        <button class="btn-primary sm ${below ? 'danger' : ''}" data-neg="send"><i class="bi bi-send"></i> ${below ? 'Send anyway' : sup && comp.who === 'supplier' ? 'Record quote' : 'Send offer'}</button>
      </div>
    </div>`;
}

function micTip(sup) {
  return sup
    ? 'Tap the mic and say the rate, e.g. "irupathaaru arai" (₹26.50 per kg).'
    : 'Tap the mic and say the amount, e.g. "aayirathu ezhupathu anju" (₹1,075) or "6 percent".';
}

function customerBar(t) {
  const lim = limits(t, S().products);
  const req = t.requested;
  const p = party(t);
  return `
    <div class="act-bar">
      ${isOpen(t) ? '' : closedNote(t)}
      ${req && isOpen(t) ? `<p class="asked"><i class="bi bi-person-raised-hand"></i> Customer asked for <b>${rupee(req.amount)}</b> (${req.pct}% off)${req.amount < lim.floor ? ' <span class="warn-chip">below your minimum</span>' : req.amount < lim.auto ? ' <span class="warn-chip soft">beyond Lalia’s limit</span>' : ''}</p>` : ''}
      ${t.status !== 'Accepted' ? `
        <div class="quick">
          ${req && isOpen(t) ? `<button class="btn-ghost sm" data-neg="accept-request"><i class="bi bi-check2"></i> Accept request ${rupee(req.amount)}</button>` : ''}
          <button class="btn-ghost sm" data-neg="focus"><i class="bi bi-arrow-left-right"></i> Counter ₹__</button>
          ${isOpen(t) ? '<button class="btn-ghost sm danger" data-neg="reject"><i class="bi bi-x-lg"></i> Reject</button>' : ''}
          <a class="btn-ghost sm" href="tel:${esc((p.phone || '').replace(/\s/g, ''))}" data-neg="call"><i class="bi bi-telephone"></i> Call customer</a>
        </div>
        <div class="composer-n">
          <label class="amt"><span>₹</span><input id="negAmount" type="text" autocomplete="off" placeholder="1075 or “aayirathu ezhupathu anju”" value="${esc(comp.amount)}" aria-label="Counter-offer amount in rupees, digits or words" /></label>
          <span class="amt-hint" id="negHint"></span>
          <button class="mic-n ${mic ? 'recording' : ''}" data-neg="mic" title="Speak the counter-offer" aria-label="Speak the counter-offer"><i class="wi-whisper" aria-hidden="true"></i></button>
          <button class="btn-primary sm" data-neg="review"><i class="bi bi-shield-check"></i> Review &amp; send</button>
        </div>
        <p class="tip-n" id="negTranscript">${mic ? '<i class="bi bi-record-circle text-red"></i> Listening… tap the mic again to stop.' : comp.transcript && !comp.pending ? `<i class="wi-whisper" aria-hidden="true"></i> “${esc(comp.transcript)}”` : micTip(false)}</p>
        ${comp.pending != null ? confirmStrip(t) : ''}
        <p class="guard-line"><i class="bi bi-shield-lock"></i> Lalia auto-approves down to <b>${rupee(lim.auto)}</b> · minimum price <b>${rupee(lim.floor)}</b> (${pctOff(t.original, lim.floor)}% max)</p>` : ''}
    </div>`;
}

function supplierBar(t) {
  const o = activeOffer(t);
  const unit = t.lines[0].unit;
  const p = party(t);
  return `
    <div class="act-bar">
      ${isOpen(t) ? '' : closedNote(t)}
      ${t.status !== 'Accepted' ? `
        <div class="quick">
          ${o && o.by === 'supplier' ? `<button class="btn-primary sm" data-neg="sup-accept"><i class="bi bi-check2"></i> Accept ${rupee(o.rate)}/${unit}</button>` : ''}
          <button class="btn-ghost sm" data-neg="focus"><i class="bi bi-arrow-left-right"></i> Counter ₹__/${unit}</button>
          ${isOpen(t) ? '<button class="btn-ghost sm danger" data-neg="sup-reject"><i class="bi bi-x-lg"></i> Reject</button>' : ''}
          <a class="btn-ghost sm" href="tel:${esc((p.phone || '').replace(/\s/g, ''))}" data-neg="call"><i class="bi bi-telephone"></i> Call supplier</a>
        </div>
        <div class="seg who">
          <span>Who's speaking?</span>
          <button class="${comp.who === 'shop' ? 'on' : ''}" data-who="shop">My counter</button>
          <button class="${comp.who === 'supplier' ? 'on' : ''}" data-who="supplier">Supplier's quote</button>
        </div>
        <div class="composer-n">
          <label class="amt"><span>₹</span><input id="negAmount" type="text" inputmode="decimal" autocomplete="off" placeholder="Rate per ${unit}" value="${esc(comp.amount)}" aria-label="Rate per ${unit}" /><span class="per">/${unit}</span></label>
          <span class="amt-hint" id="negHint"></span>
          <button class="mic-n ${mic ? 'recording' : ''}" data-neg="mic" title="Record by voice" aria-label="Record by voice"><i class="wi-whisper" aria-hidden="true"></i></button>
          <button class="btn-primary sm" data-neg="review"><i class="bi bi-shield-check"></i> Review</button>
        </div>
        <p class="tip-n" id="negTranscript">${mic ? '<i class="bi bi-record-circle text-red"></i> Listening… tap the mic again to stop.' : comp.transcript && !comp.pending ? `<i class="wi-whisper" aria-hidden="true"></i> “${esc(comp.transcript)}”` : micTip(true)}</p>
        ${comp.pending != null ? confirmStrip(t) : ''}` : ''}
    </div>`;
}

function updateHint(t) {
  const el = $('#negHint');
  if (!el || !t) return;
  const v = parseMoney(comp.amount) ?? (comp.amount.trim() ? amountFromSpeech(t, comp.amount) : null);
  if (v == null) { el.textContent = ''; el.className = 'amt-hint'; return; }
  const prefix = parseMoney(comp.amount) == null ? `${rupee(v)} · ` : '';
  if (t.kind === 'supplier') {
    const qty = t.lines[0].qty;
    const p = prod(t.lines[0].productId);
    const margin = p ? Math.round((1 - v / p.price) * 100) : null;
    el.textContent = `${prefix}= ${rupee(round(v * qty, 2))} for ${fmtQty(qty, t.lines[0].unit)}${margin != null ? ` · margin ${margin}%` : ''}`;
    el.className = 'amt-hint' + (margin != null && margin < 10 ? ' bad' : '');
    return;
  }
  const lim = limits(t, S().products);
  el.textContent = `${prefix}${pctOff(t.original, v)}% off · saves ${rupee(round(t.original - v, 2))}${v < lim.floor ? ' · below minimum' : ''}`;
  el.className = 'amt-hint' + (v < lim.floor ? ' bad' : v < lim.auto ? ' warn' : '');
}

const parseMoney = s => {
  const v = Number(String(s).replace(/[₹,\s]/g, ''));
  return String(s).trim() && Number.isFinite(v) && v > 0 ? round(v, 2) : null;
};

// ── Info (right) ────────────────────────────────────────────
function renderInfo(t) {
  const pane = $('#infoPane');
  if (!t) { memo('info', 'none', () => { pane.innerHTML = ''; }); return; }
  const s = S();
  memo('info', JSON.stringify([t.id, t.status, t.kind === 'customer' ? s.orders.filter(o => o.customerId === t.customerId).length : 0,
    t.lines.map(l => { const p = prod(l.productId); return p && [p.price, p.minPrice, p.autoPct, p.maxDiscount, p.discountRules, p.cost, p.stock, p.incoming]; }),
    s.threads.length]), () => {
    pane.innerHTML = t.kind === 'supplier' ? supplierInfo(t) : customerInfo(t);
  });
}

function customerInfo(t) {
  const s = S();
  const c = party(t);
  const orders = history(s, t.customerId);
  const ltv = orders.reduce((a, o) => a + o.total, 0);
  const disc = orders.reduce((a, o) => a + (o.discount || 0), 0);
  const recent = orders.filter(o => o.ts > Date.now() - 60 * DAY);
  const regular = recent.length >= 6;
  const every = recent.length > 1 ? Math.round((recent[recent.length - 1].ts - recent[0].ts) / DAY / (recent.length - 1)) : null;
  const last = orders[orders.length - 1];
  const freq = new Map();
  orders.forEach(o => o.items.forEach(i => freq.set(i.productId, (freq.get(i.productId) || 0) + 1)));
  const top = [...freq].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const past = s.threads.filter(x => x.kind === 'customer' && x.customerId === t.customerId).sort((a, b) => b.createdTs - a.createdTs);
  const lim = limits(t, s.products);
  const onePct = round(t.original / 100, 2);
  return `
    <section class="info-card">
      <div class="ic-head"><span class="ic-av">${c.avatar}</span><div><strong>${esc(c.name)}</strong><small>${esc(c.kind || '')}${c.area ? ' · ' + esc(c.area) : ''}</small>${c.phone ? `<small><i class="bi bi-telephone"></i> ${esc(c.phone)}</small>` : ''}</div></div>
      <div class="ic-tags">${regular ? `<span class="pill ok"><i class="bi bi-star-fill"></i> Regular customer</span>` : '<span class="pill">Occasional customer</span>'}${every ? `<span class="pill">orders every ~${every} d</span>` : ''}</div>
      <dl class="kv">
        <div><dt>Past orders</dt><dd>${orders.length}</dd></div>
        <div><dt>Lifetime value</dt><dd>${rupee(ltv)}</dd></div>
        <div><dt>Average order</dt><dd>${rupee(orders.length ? ltv / orders.length : 0)}</dd></div>
        <div><dt>Last order</dt><dd>${last ? timeAgo(last.ts) : '—'}</dd></div>
        <div><dt>Discounts given</dt><dd>${rupee(disc)}${ltv ? ` <small>(${round(disc / ltv * 100, 1)}% of spend)</small>` : ''}</dd></div>
        <div><dt>Negotiations</dt><dd>${past.length} <small>(${past.filter(x => x.status === 'Accepted').length} accepted)</small></dd></div>
      </dl>
      ${top.length ? `<p class="mem-sub">Usually buys</p><div class="chips">${top.map(([pid, n]) => `<span class="chip">${esc(prod(pid)?.name || pid)} <b>×${n}</b></span>`).join('')}</div>` : ''}
      <p class="decide"><i class="bi bi-lightbulb"></i> Each extra 1% on this request costs you <b>${rupee(onePct)}</b>.</p>
    </section>
    <section class="info-card">
      <h4><i class="bi bi-shield-lock"></i> Price rules for this request</h4>
      <table class="mini-table">
        <thead><tr><th>Item</th><th class="r">Price</th><th class="r">Min</th><th class="r">Auto</th><th class="r">Max</th><th></th></tr></thead>
        <tbody>${t.lines.map(l => {
          const p = prod(l.productId); const g = guard(p);
          return `<tr><td>${esc(p?.name.replace(/\s*\(.*?\)/, '') || l.name)}</td><td class="r">${rupee(p?.price ?? l.price)}</td><td class="r">${rupee(g.minPrice)}</td><td class="r">${g.autoPct}%</td><td class="r">${g.maxPct}%</td>
            <td>${p ? `<button class="mini" data-edit-product="${p.id}" title="Edit rules"><i class="bi bi-pencil"></i></button>` : ''}</td></tr>`;
        }).join('')}</tbody>
      </table>
      <p class="muted small">Lalia offers bulk rules and goes down to <b>${rupee(lim.auto)}</b> on her own; below that she asks you. She never offers below <b>${rupee(lim.floor)}</b>.</p>
    </section>
    <section class="info-card">
      <h4><i class="bi bi-clock-history"></i> All discussions with ${esc(c.name)}</h4>
      ${past.map(x => `<button class="past-th ${x.id === t.id ? 'on' : ''}" data-thread="${x.id}"><span>${x.id} · ${esc(itemsLabel(x))}</span><span class="pill ${x.status.toLowerCase()}">${x.status}</span><small>${dateTime(x.createdTs)}${x.final != null ? ` · ${rupee(x.final)}` : ''}</small></button>`).join('')}
    </section>`;
}

function supplierInfo(t) {
  const s = S();
  const sup = party(t);
  const l = t.lines[0];
  const p = prod(l.productId);
  const past = s.threads.filter(x => x.kind === 'supplier' && x.lines[0].productId === l.productId && x.status === 'Accepted' && x.id !== t.id);
  const o = activeOffer(t);
  return `
    <section class="info-card">
      <div class="ic-head"><span class="ic-av">${sup.avatar}</span><div><strong>${esc(sup.name)}</strong><small>${esc(sup.place || 'Supplier')}</small>${sup.phone ? `<small><i class="bi bi-telephone"></i> ${esc(sup.phone)}</small>` : ''}</div></div>
      ${sup.items?.length ? `<p class="mem-sub">Supplies</p><div class="chips">${sup.items.map(id => `<span class="chip">${esc(prod(id)?.name || id)}</span>`).join('')}</div>` : ''}
      <dl class="kv">
        <div><dt>Discussions</dt><dd>${s.threads.filter(x => x.supplierId === t.supplierId).length}</dd></div>
        <div><dt>Delivery</dt><dd>${t.delivery || '—'}</dd></div>
      </dl>
    </section>
    ${p ? `<section class="info-card">
      <h4><i class="bi bi-box-seam"></i> ${esc(p.name)} in your shop</h4>
      <dl class="kv">
        <div><dt>Selling price</dt><dd>${rupee(p.price)}/${p.unit}</dd></div>
        <div><dt>Cost price now</dt><dd>${rupee(p.cost)}/${p.unit}</dd></div>
        ${o ? `<div><dt>Margin at ${rupee(o.rate)}</dt><dd>${Math.round((1 - o.rate / p.price) * 100)}%</dd></div>` : ''}
        <div><dt>Stock</dt><dd>${fmtQty(p.stock, p.unit)}</dd></div>
        <div><dt>Incoming</dt><dd>${p.incoming ? `${fmtQty(p.incoming, p.unit)}${p.incomingDate ? ' · ' + p.incomingDate : ''}` : '—'}</dd></div>
      </dl>
      ${past.length ? `<p class="mem-sub">Earlier agreed rates</p>${past.map(x => `<p class="mem-line">${dateTime(x.closedTs)} · ${rupee(x.finalRate)}/${p.unit}</p>`).join('')}` : ''}
      <p class="muted small">Accepting a quote updates the catalogue cost price and adds the quantity as expected stock (receive it from the Stock tab).</p>
    </section>` : ''}`;
}

// ── Events ──────────────────────────────────────────────────
function onInput(e) {
  if (e.target.id === 'negAmount') {
    comp.amount = e.target.value;
    updateHint(store.thread(selected[tab]));
  }
}

function onClick(e) {
  const el = e.target.closest('[data-thread],[data-filter],[data-neg],[data-who],[data-play-tm],[data-bill],[data-edit-product],[data-action="new-supplier"]');
  if (!el) return;
  const t = selected[tab] ? store.thread(selected[tab]) : null;
  if (el.dataset.thread) { selected[tab] = el.dataset.thread; window.history.replaceState(null, '', '#' + el.dataset.thread); render(); return; }
  if (el.dataset.filter) { filter = el.dataset.filter; render(true); return; }
  if (el.dataset.who) { comp.who = el.dataset.who; render(); return; }
  if (el.dataset.playTm) return playTm(t, el.dataset.playTm);
  if (el.dataset.bill) return dashboard.openBill(el.dataset.bill);
  if (el.dataset.editProduct) return dashboard.openProduct(el.dataset.editProduct);
  if (el.dataset.action === 'new-supplier') return openSupplierDialog();
  if (!t) return;
  switch (el.dataset.neg) {
    case 'focus': $('#negAmount')?.focus(); break;
    case 'review': {
      const v = parseMoney(comp.amount) ?? amountFromSpeech(t, comp.amount);
      if (v == null) { toast(t.kind === 'supplier' ? 'Enter the rate per unit' : 'Enter the counter amount in ₹'); $('#negAmount')?.focus(); return; }
      review(t, v);
      break;
    }
    case 'accept-request': if (t.requested?.amount) { comp.amount = String(t.requested.amount); review(t, t.requested.amount); } break;
    case 'hear': speakConfirm(t); break;
    case 'change': comp.pending = null; render(); setTimeout(() => $('#negAmount')?.select(), 0); break;
    case 'send': send(t); break;
    case 'reject':
      if (!confirm(`Tell ${party(t).name} there's no further discount?`)) return;
      engine.vendorReject(t.id);
      toast('Customer told: no further discount');
      break;
    case 'call': engine.vendorCall(t.id); toast(`Calling ${party(t).name}${party(t).phone ? ' · ' + party(t).phone : ''}`); break;
    case 'mic': toggleMic(t); break;
    case 'sup-accept': {
      const o = activeOffer(t);
      if (!o || !confirm(`Accept ${rupee(o.rate)}/${t.lines[0].unit} (${rupee(o.amount)}) from ${party(t).name}?`)) return;
      engine.supplierAccept(t.id);
      const p = prod(t.lines[0].productId);
      toast(`${p.name}: cost price now ${rupee(p.cost)}/${p.unit} · ${fmtQty(p.incoming, p.unit)} expected`);
      break;
    }
    case 'sup-reject':
      if (!confirm('Reject this supplier quote?')) return;
      engine.supplierReject(t.id);
      break;
  }
}

/** The double-check: show and speak the amount before anything is sent. */
function review(t, amount) {
  comp.pending = round(amount, 2);
  comp.amount = String(comp.pending);
  render();
  speakConfirm(t);
}

function speakConfirm(t) {
  if (comp.pending == null) return;
  const L = S().settings.lang;
  const sup = t.kind === 'supplier';
  const speech = l => (sup
    ? amountSpeech(l, { amount: round(comp.pending * t.lines[0].qty, 2), items: t.lines, products: S().products, rate: comp.pending })
    : amountWords(comp.pending, l));
  const text = T(L, 'confirm_amount_say', { speech: speech(L), supplier: sup && comp.who === 'supplier' });
  const alt = L === 'ta' ? T('tanglish', 'confirm_amount_say', { speech: speech('tanglish'), supplier: sup && comp.who === 'supplier' }) : null;
  voice.stopSpeaking();
  voice.speak(text, { lang: L, alt });
}

async function send(t) {
  const amt = comp.pending;
  if (amt == null) return;
  const name = party(t).name;
  let note = comp.transcript;
  // An English note goes to a Tamil / Tanglish customer translated (the amount itself always comes from the template).
  const L = S().settings.lang;
  if (note && t.kind === 'customer' && L !== 'en' && !stt.looksTamil(note) && stt.status.translate) {
    const tr = await stt.translate(note, L);
    if (tr) note = tr;
  }
  const url = comp.audioUrl;
  let tmId;
  if (t.kind === 'supplier') {
    tmId = engine.supplierOffer(t.id, amt, { by: comp.who, note, voice: !!note });
    toast(comp.who === 'supplier' ? `Supplier quote ${rupee(amt)}/${t.lines[0].unit} recorded` : `Counter ${rupee(amt)}/${t.lines[0].unit} noted for ${name}`);
  } else {
    if (amt < limits(t, S().products).floor && !confirm(`${rupee(amt)} is below your minimum price. Send anyway?`)) return;
    tmId = engine.vendorOffer(t.id, amt, { note, voice: !!note });
    toast(`Offer ${rupee(amt)} sent to ${name} as voice + text`);
  }
  if (tmId && url) voice.attachRecording(tmId, url);
  comp = fresh(t.id);
  render(true);
}

function stopMic() { if (mic) { mic.stop(); mic = null; } }

function toggleMic(t) {
  if (mic) { mic.stop(); return; }
  if (!voice.canListen) { toast('Voice input needs Chrome or Edge. Type the amount instead.'); return; }
  voice.stopSpeaking();
  comp.transcript = '';
  comp.pending = null;
  mic = voice.listen({
    lang: S().settings.asrLang,
    record: true,
    onInterim: text => { const el = $('#negTranscript'); if (el) el.innerHTML = `<i class="wi-whisper" aria-hidden="true"></i> ${esc(text)}`; },
    onFinal: (text, meta) => {
      mic = null;
      if (comp.tid !== t.id) return;   // the vendor moved to another thread meanwhile
      comp.transcript = text;
      comp.audioUrl = meta.audioUrl || null;
      const amt = amountFromSpeech(t, text);
      if (amt == null) { render(); toast(text ? `Couldn't hear an amount in “${text}”. Say it again or type it.` : "Didn't catch that. Tap the mic and speak again."); return; }
      review(t, amt);
    },
    onError: err => {
      if (err === 'fallback') { toast('Tamil speech recognition unavailable here, using English (India).'); return; }
      toast(voice.micError(err));
    },
  });
  render();
}

/** "aayirathu ezhupathu anju" → 1075; "6 percent" → 6% off the original (or the current rate for suppliers). */
function amountFromSpeech(t, text) {
  const pct = extractPct(text);
  if (t.kind === 'supplier') {
    const base = activeOffer(t)?.rate ?? t.offers[0]?.rate;
    if (pct != null && base) return round(base * (1 - pct / 100), 2);
    const v = parseAmount(text);
    if (v == null) return null;
    const qty = t.lines[0].qty;
    return v > (base || 0) * 4 ? round(v / qty, 2) : v;   // a total was said: convert to a rate
  }
  if (pct != null) return floorRupee(t.original * (1 - pct / 100));
  return parseAmount(text);
}

function playTm(t, id) {
  const m = t?.messages.find(x => x.id === id);
  if (!m) return;
  voice.stopSpeaking();
  const o = m.offerId ? t.offers.find(x => x.id === m.offerId) : null;
  if (m.from === 'customer' || (m.kind === 'voice' && !o)) return voice.replay(m.chatMsgId || m.id, m.text);
  if (m.kind === 'voice' && m.text && o) return voice.replay(m.id, m.text);
  if (o) {
    const L = S().settings.lang;
    const say = l => amountSpeech(l, { amount: o.amount, items: t.lines, products: S().products, rate: t.kind === 'supplier' ? o.rate : null });
    voice.speak(say(L), { lang: L, alt: L === 'ta' ? say('tanglish') : null, pitch: m.from === 'vendor' ? 0.85 : 1 });
  }
}

function fmtWait(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s2 = sec % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${String(s2).padStart(2, '0')}`;
}

function tickTimers() {
  if (!visible()) return;
  const now = Date.now();
  $$('[data-wait]').forEach(el => { el.innerHTML = `<i class="bi bi-hourglass-split"></i> ${fmtWait(now - Number(el.dataset.wait))}`; });
}

// ── New supplier negotiation ────────────────────────────────
let supMic = null;
function openSupplierDialog() {
  const s = S();
  const f = $('#supplierForm');
  $('#supSupplier').innerHTML = s.suppliers.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('') + '<option value="__new">+ New supplier…</option>';
  $('#supProduct').innerHTML = s.products.map(p => `<option value="${p.id}">${esc(p.name)} (${p.unit})</option>`).join('');
  f.reset();
  f.delivery.value = new Date(startOfToday() + DAY).toISOString().slice(0, 10);
  f.newName.closest('label').hidden = true;
  $('#supSupplier').onchange = () => { f.newName.closest('label').hidden = $('#supSupplier').value !== '__new'; };
  $('#supHeard').textContent = '';
  $('#supplierDialog').showModal();
}

function supplierDialogMic(btn) {
  if (supMic) { supMic.stop(); return; }
  if (!voice.canListen) { toast('Voice input needs Chrome or Edge'); return; }
  btn.classList.add('recording');
  supMic = voice.listen({
    lang: S().settings.asrLang, record: false,
    onInterim: text => { $('#supHeard').innerHTML = `<i class="wi-whisper" aria-hidden="true"></i> ${esc(text)}`; },
    onFinal: text => {
      supMic = null;
      btn.classList.remove('recording');
      const v = parseAmount(text);
      $('#supHeard').textContent = text ? `Heard: “${text}”${v != null ? ` → ₹${v}` : ' (no amount found)'}` : '';
      if (v != null) $('#supplierForm').rate.value = v;
    },
    onError: err => toast(voice.micError(err)),
  });
}

function saveSupplierThread(e) {
  e.preventDefault();
  const f = e.target;
  const supplierId = $('#supSupplier').value;
  const rate = Number(f.rate.value), qty = Number(f.qty.value);
  if (!(rate > 0) || !(qty > 0)) { toast('Enter quantity and rate'); return; }
  if (supplierId === '__new' && !f.newName.value.trim()) { toast('Enter the supplier name'); return; }
  const heard = $('#supHeard').textContent.match(/“(.*)”/);
  const tid = engine.newSupplierThread({
    supplierId: supplierId === '__new' ? null : supplierId, supplierName: f.newName.value.trim(),
    productId: $('#supProduct').value, qty, rate, delivery: f.delivery.value, note: heard ? heard[1] : '', voice: !!heard,
  });
  $('#supplierDialog').close();
  if (tid) { tab = 'supplier'; selected.supplier = tid; render(true); toast(`Supplier negotiation ${tid} opened`); }
}
