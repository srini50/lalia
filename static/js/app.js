// app.js — shared shell for every page (Flask renders one template per page).
//
// Loads the page's module, keeps the nav badges current, and handles the controls
// that exist everywhere: spoken language, mute, reset, "speak amount" buttons and
// PDF downloads. All pages share one state (localStorage), so a change on one page
// shows on the others, including other open tabs.

import * as store from './store.js';
import * as engine from './engine.js';
import * as voice from './voice.js';
import * as docs from './docs.js';
import { bindDialogs, openBill } from './dashboard.js';
import { amountSpeech } from './amounts.js';
import { stats as negStats } from './negotiation.js';
import { balanceInfo, OPEN_PO } from './purchasing.js';
import { $, toast } from './utils.js';

const PAGES = {
  vendor: () => import('./vendordesk.js'),
  customer: () => import('./customer.js'),
  orders: () => import('./dashboard.js'),
  negotiations: () => import('./negotiations.js'),
  credit: () => import('./creditbook.js'),
};

await store.load();
engine.tick();
bindDialogs();
voice.setMuted(store.get().settings.muted);

const page = document.body.dataset.page;
const mod = await PAGES[page]();
mod.init();
if (page === 'orders') {
  store.quiet(s => { s.settings.lastSeenDash = Date.now(); });
  import('./inventory.js').then(m => m.init());
}

// ── Connection status (the server keeps the data; this device caches it) ──
function showNet(n) {
  let el = document.getElementById('netStatus');
  if (!el) {
    el = document.createElement('span');
    el.id = 'netStatus';
    el.className = 'net-pill';
    el.setAttribute('role', 'status');
    document.querySelector('.appbar-actions')?.prepend(el);
  }
  el.hidden = n.online && !n.error;
  el.classList.toggle('offline', !n.online);
  el.innerHTML = !n.online ? '<i class="bi bi-cloud-slash"></i> Offline: changes saved on this device'
    : n.error ? `<i class="bi bi-exclamation-triangle"></i> Not saved: ${n.error}` : '';
  el.title = !n.online ? 'The server cannot be reached. Lalia keeps working and saves when it is back.' : '';
}
store.onStatus(showNet);
showNet(store.status());

// ── Nav badges ──────────────────────────────────────────────
let lastWaiting = null;
function setBadge(key, n, title) {
  const b = document.getElementById('badge-' + key);
  if (!b) return;
  b.hidden = !n;
  b.textContent = n;
  if (title) b.title = title;
}
function updateShell() {
  const s = store.get();
  const since = s.settings.lastSeenDash || 0;
  const vendorWaiting = s.pos.filter(p => p.status === 'Disputed' || (OPEN_PO.includes(p.status) && p.ack?.status === 'pending')).length;
  setBadge('vendor', vendorWaiting, 'Pending acknowledgements and disputes');
  setBadge('orders', page === 'orders' ? 0 : s.orders.filter(o => o.ts > since && o.channel !== 'history').length + s.complaints.filter(c => c.ts > since).length, 'New orders and complaints');
  const waiting = negStats(s).waiting;
  setBadge('negotiations', waiting, 'Waiting for your reply');
  const overdue = [...s.customers.map(c => balanceInfo(s, 'customer', c.id)), ...s.suppliers.map(v => balanceInfo(s, 'vendor', v.id))].filter(b => b.overdue > 0).length;
  setBadge('credit', overdue, 'Overdue accounts');
  if (lastWaiting != null && waiting > lastWaiting) chime('New price request waiting in Negotiations');
  lastWaiting = waiting;
  $('#langSelect').value = s.settings.lang;
  $('#globalMute').innerHTML = `<i class="bi bi-volume-${s.settings.muted ? 'mute' : 'up'}-fill"></i>`;
  $('#globalMute').setAttribute('aria-label', s.settings.muted ? 'Unmute Lalia' : 'Mute Lalia');
}

let audio = null;
function chime(msg) {
  if (store.get().settings.muted) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = audio.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + i * 0.14);
      g.gain.exponentialRampToValueAtTime(0.18, t0 + i * 0.14 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.14 + 0.25);
      o.connect(g).connect(audio.destination);
      o.start(t0 + i * 0.14);
      o.stop(t0 + i * 0.14 + 0.3);
    });
  } catch { /* audio not available */ }
  if (msg) toast(msg);
}

store.subscribe(() => { mod.render(); updateShell(); });

// ── Speak amount (every view) ───────────────────────────────
function sayAmount(ds) {
  const s = store.get();
  const L = s.settings.lang;
  let opts;
  if (ds.sayOrder) {
    const o = s.orders.find(x => x.id === ds.sayOrder);
    if (!o) return;
    opts = { amount: o.total, items: o.items, products: s.products, label: 'total' };
  } else if (ds.sayPo) {
    const po = s.pos.find(x => x.id === ds.sayPo);
    if (!po) return;
    opts = { amount: Number(ds.sayAmount), items: ds.sayLines ? JSON.parse(ds.sayLines) : null, products: s.products, label: ds.sayLabel || 'total', rate: ds.sayRate ? Number(ds.sayRate) : null };
  } else {
    const t = ds.sayThread ? store.thread(ds.sayThread) : null;
    opts = { amount: Number(ds.sayAmount), items: t ? t.lines : (ds.sayLines ? JSON.parse(ds.sayLines) : null), products: s.products, label: ds.sayLabel || null, rate: ds.sayRate ? Number(ds.sayRate) : null };
  }
  voice.stopSpeaking();
  voice.speak(amountSpeech(L, opts), { lang: L, alt: L === 'ta' ? amountSpeech('tanglish', opts) : null });
}

function pdf(fn) {
  try { fn(); } catch (e) { toast(e.message); }
}

document.addEventListener('click', e => {
  const say = e.target.closest('[data-say-amount],[data-say-order]');
  if (say && (say.dataset.sayAmount || say.dataset.sayOrder)) { e.preventDefault(); sayAmount(say.dataset); return; }
  const bp = e.target.closest('[data-bill-pdf]');
  if (bp && bp.dataset.billPdf) {
    const s = store.get();
    const o = s.orders.find(x => x.id === bp.dataset.billPdf);
    if (o) pdf(() => docs.billPdf(o, s.customers.find(c => c.id === o.customerId)));
    return;
  }
  const ob = e.target.closest('[data-open-bill]');
  if (ob) { openBill(ob.dataset.openBill); return; }
  const el = e.target.closest('[data-action]');
  if (!el || el.closest('dialog')) return;
  switch (el.dataset.action) {
    case 'reset-demo':
      if (!confirm('Reset all demo data (vendor calls, purchase orders, orders, chats, credit book, negotiations)?')) return;
      voice.stopSpeaking();
      store.reset().then(() => {
        lastWaiting = null;
        if (page === 'customer') engine.ensureGreeting(store.get().settings.customerId);
        toast('Demo data reset');
      });
      break;
    case 'toggle-mute':
      store.update(s => { s.settings.muted = !s.settings.muted; });
      voice.setMuted(store.get().settings.muted);
      toast(store.get().settings.muted ? 'Lalia voice muted' : 'Lalia voice on');
      break;
    case 'clear-chat': mod.clearChat?.(); break;
  }
});

$('#langSelect').addEventListener('change', e => store.update(s => { s.settings.lang = e.target.value; }));

document.addEventListener('lalia:open-thread', e => {
  location.href = '/negotiations' + (e.detail ? '#' + encodeURIComponent(e.detail) : '');
});

// Refresh "time ago" labels and expire old offers.
setInterval(() => { engine.tick(); mod.render(); updateShell(); }, 30000);

mod.render(true);
updateShell();

export { pdf, chime };
