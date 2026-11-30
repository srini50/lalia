// dashboard.js — shopkeeper dashboard: orders board, bills, stock, catalogue,
// discount requests, complaints, restock notify list and stats.

import * as store from './store.js';
import * as engine from './engine.js';
import { isOpen, activeOffer, guard, stats as negStats } from './negotiation.js';
import { $, $$, esc, rupee, fmtQty, clock, dateTime, timeAgo, startOfToday, round, toast } from './utils.js';

const COLS = ['New', 'Packing', 'Out for delivery', 'Delivered'];
const COL_ICON = { New: 'inbox', Packing: 'box-seam', 'Out for delivery': 'truck', Delivered: 'check2-circle' };
const S = () => store.get();
const cust = id => S().customers.find(c => c.id === id) || { name: id, avatar: '👤' };
const prod = id => S().products.find(p => p.id === id);

let tab = 'board';
let sigs = {};
let editingId = null;

const visible = () => !$('#dashboardView').hidden;
function memo(key, sig, fn) { if (sigs[key] === sig) return; sigs[key] = sig; fn(); }

export function init() {
  $$('.tab-btn').forEach(b => b.addEventListener('click', () => {
    tab = b.dataset.tab;
    $$('.tab-btn').forEach(x => x.classList.toggle('active', x === b));
    ['board', 'stock', 'catalogue'].forEach(k => { $('#tab-' + k).hidden = k !== tab; });
    render(true);
  }));

  $('#stockSearch').addEventListener('input', () => render(true));
  $('#lowOnly').addEventListener('change', () => render(true));
  $('#catSearch').addEventListener('input', () => render(true));

  // Board drag & drop
  const board = $('#board');
  board.addEventListener('dragstart', e => {
    const card = e.target.closest('[data-order]');
    if (!card) return;
    e.dataTransfer.setData('text/plain', card.dataset.order);
    card.classList.add('dragging');
  });
  board.addEventListener('dragend', e => e.target.closest?.('[data-order]')?.classList.remove('dragging'));
  board.addEventListener('dragover', e => {
    const col = e.target.closest('.col');
    if (!col) return;
    e.preventDefault();
    $$('.col', board).forEach(c => c.classList.toggle('drop', c === col));
  });
  board.addEventListener('dragleave', e => { if (!board.contains(e.relatedTarget)) $$('.col', board).forEach(c => c.classList.remove('drop')); });
  board.addEventListener('drop', e => {
    const col = e.target.closest('.col');
    if (!col) return;
    e.preventDefault();
    $$('.col', board).forEach(c => c.classList.remove('drop'));
    const id = e.dataTransfer.getData('text/plain');
    if (id) engine.setOrderStatus(id, col.dataset.status);
  });

  // Stock table edits
  $('#stockTable').addEventListener('change', e => {
    const inp = e.target.closest('input[data-field]');
    if (!inp) return;
    const v = Number(inp.value);
    if (!Number.isFinite(v) || v < 0) { toast('Enter a valid number'); render(true); return; }
    const p = prod(inp.dataset.id);
    const wasOut = p.stock <= 0;
    engine.updateProduct(inp.dataset.id, { [inp.dataset.field]: v });
    if (inp.dataset.field === 'stock' && wasOut && v > 0) {
      const n = S().notifyList.filter(x => x.productId === p.id && x.status === 'notified' && Date.now() - x.notifiedTs < 3000).length;
      toast(n ? `${p.name} restocked: ${n} customer(s) notified in chat` : `${p.name} restocked`);
    } else toast(`${p.name} updated`);
  });

  document.addEventListener('click', onClick);
}

/** Shared dialogs (bill, product editor) work on every page. */
let dialogsBound = false;
export function bindDialogs() {
  if (dialogsBound) return;
  dialogsBound = true;
  $('#productForm')?.addEventListener('submit', saveProduct);
  $('#billDialog')?.addEventListener('close', () => document.body.classList.remove('printing-bill'));
  document.addEventListener('click', e => {
    const el = e.target.closest('dialog [data-action]');
    if (!el) return;
    switch (el.dataset.action) {
      case 'close-dialog': el.closest('dialog').close(); break;
      case 'print-bill': document.body.classList.add('printing-bill'); window.print(); break;
      case 'delete-product': deleteProduct(); break;
    }
  });
}

function onClick(e) {
  const el = e.target.closest('[data-move],[data-bill],[data-open-thread],[data-receive],[data-cmp-status],[data-notify-done],[data-edit-product],[data-action]');
  if (!el || !el.closest('#dashboardView')) return;
  if (el.dataset.move) return engine.setOrderStatus(el.dataset.move, el.dataset.to);
  if (el.dataset.bill) return openBill(el.dataset.bill);
  if ('openThread' in el.dataset) { document.dispatchEvent(new CustomEvent('lalia:open-thread', { detail: el.dataset.openThread })); return; }
  if (el.dataset.receive) { const p = prod(el.dataset.receive); engine.receiveStock(p.id); toast(`${p.name}: received into stock`); return; }
  if (el.dataset.cmpStatus) { const [id, st] = el.dataset.cmpStatus.split('|'); engine.setComplaintStatus(id, st); return; }
  if (el.dataset.notifyDone) return engine.resolveNotify(el.dataset.notifyDone);
  if (el.dataset.editProduct) return openProduct(el.dataset.editProduct);
  if (el.dataset.action === 'new-product') openProduct(null);
}

export function render(force = false) {
  if (!visible()) return;
  if (force) sigs = {};
  $('#dashDate').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  renderStats();
  if (tab === 'board') {
    renderBoard();
    renderNegotiations();
    renderComplaints();
    renderNotify();
  } else if (tab === 'stock') renderStock();
  else renderCatalogue();
}

// ── Stats ───────────────────────────────────────────────────
function renderStats() {
  const s = S();
  const today = startOfToday();
  const todays = s.orders.filter(o => o.ts >= today);
  const revenue = todays.reduce((a, o) => a + o.total, 0);
  const byItem = new Map();
  todays.forEach(o => o.items.forEach(i => byItem.set(i.name, (byItem.get(i.name) || 0) + i.net)));
  const top = [...byItem].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const openC = s.complaints.filter(c => c.status === 'Open').length;
  const pendingD = negStats(s).waiting;
  const low = s.products.filter(p => p.stock <= p.lowAt).length;
  memo('stats', JSON.stringify([todays.length, revenue, top, openC, pendingD, low]), () => {
    $('#stats').innerHTML = `
      <div class="stat"><span class="stat-ic green"><i class="bi bi-bag-check"></i></span><div><p>Today's orders</p><strong>${todays.length}</strong></div></div>
      <div class="stat"><span class="stat-ic saffron"><i class="bi bi-currency-rupee"></i></span><div><p>Revenue today</p><strong>${rupee(revenue)}</strong></div></div>
      <div class="stat wide"><span class="stat-ic blue"><i class="bi bi-trophy"></i></span><div><p>Top items today</p><strong class="small">${top.length ? top.map(([n, v]) => `${esc(n)} <em>${rupee(v)}</em>`).join(' · ') : '—'}</strong></div></div>
      <div class="stat ${openC ? 'alert' : ''}"><span class="stat-ic red"><i class="bi bi-exclamation-octagon"></i></span><div><p>Open complaints</p><strong>${openC}</strong></div></div>
      <div class="stat ${pendingD ? 'alert' : ''}"><span class="stat-ic violet"><i class="bi bi-chat-dots"></i></span><div><p>Negotiations waiting</p><strong>${pendingD}</strong></div></div>
      <div class="stat ${low ? 'warn' : ''}"><span class="stat-ic amber"><i class="bi bi-box"></i></span><div><p>Low / out of stock</p><strong>${low}</strong></div></div>`;
  });
}

// ── Orders board ────────────────────────────────────────────
function renderBoard() {
  const s = S();
  const today = startOfToday();
  const orders = s.orders.filter(o => o.ts >= today || o.status !== 'Delivered').sort((a, b) => b.ts - a.ts);
  const minute = Math.floor(Date.now() / 60000);
  memo('board', JSON.stringify([orders.map(o => [o.id, o.status]), minute]), () => {
    $('#board').innerHTML = COLS.map((col, ci) => {
      const list = orders.filter(o => o.status === col);
      return `
        <div class="col" data-status="${col}">
          <div class="col-head"><i class="bi bi-${COL_ICON[col]}"></i> ${col} <span class="count">${list.length}</span></div>
          <div class="col-body">
            ${list.length ? list.map(o => orderCard(o, ci)).join('') : '<p class="empty">No orders</p>'}
          </div>
        </div>`;
    }).join('');
  });
}

function orderCard(o, ci) {
  const c = cust(o.customerId);
  const fresh = Date.now() - o.ts < 120000;
  const prev = COLS[ci - 1], next = COLS[ci + 1];
  return `
    <article class="ocard ${fresh ? 'fresh' : ''}" draggable="true" data-order="${o.id}">
      <header><strong>${o.id}</strong>${fresh ? '<span class="new-tag">NEW</span>' : ''}<span class="muted">${clock(o.ts)}</span></header>
      <div class="oc-cust">${c.avatar} ${esc(c.name)} <span class="via"><i class="wi-whisper" aria-hidden="true"></i> voice</span>${o.payment ? ` <span class="pay-pill ${o.payment.method}">${{ cash: 'Cash', upi: 'UPI', credit: 'Kadan' }[o.payment.method]}</span>` : ''}</div>
      <ul>${o.items.slice(0, 5).map(i => `<li><span>${esc(i.name)}</span><span>${fmtQty(i.qty, i.unit)}</span></li>`).join('')}</ul>
      ${o.items.length > 5 ? `<p class="more">+${o.items.length - 5} more</p>` : ''}
      ${o.negotiation ? `<p class="neg-tag"><i class="bi bi-chat-dots"></i> Negotiated ${rupee(o.negotiation.original)} → <b>${rupee(o.negotiation.amount)}</b> · ${o.negotiation.threadId}</p>` : ''}
      <footer>
        <div><strong>${rupee(o.total)}</strong>${o.discount ? ` <span class="disc">−${rupee(o.discount)}</span>` : ''}</div>
        <div class="oc-btns">
          <button class="mini" data-say-order="${o.id}" title="Speak amount" aria-label="Speak amount"><i class="bi bi-volume-up-fill"></i></button>
          <button class="mini" data-bill="${o.id}" title="Bill"><i class="bi bi-receipt"></i></button>
          ${prev ? `<button class="mini" data-move="${o.id}" data-to="${prev}" title="Back to ${prev}"><i class="bi bi-arrow-left"></i></button>` : ''}
          ${next ? `<button class="mini primary" data-move="${o.id}" data-to="${next}" title="Move to ${next}">${next === 'Out for delivery' ? 'Dispatch' : next} <i class="bi bi-arrow-right"></i></button>` : ''}
        </div>
      </footer>
    </article>`;
}

// ── Bill ────────────────────────────────────────────────────
export function openBill(id) {
  const o = S().orders.find(x => x.id === id);
  if (!o) return;
  const c = cust(o.customerId);
  $('#billContent').innerHTML = `
    <div class="bill-head">
      <h2>VEL MART</h2>
      <p>Family Supermarket · Tamil Nadu</p>
      <div class="bill-meta"><span>Bill No: <b>${o.id}</b></span><span>${dateTime(o.ts)}</span></div>
      <div class="bill-meta"><span>Customer: <b>${esc(c.name)}</b>${c.area ? `, ${esc(c.area)}` : ''}</span><span>Status: ${o.status}</span></div>
    </div>
    <table class="bill-table">
      <thead><tr><th>#</th><th>Item</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th><th class="r">Disc</th><th class="r">Net</th></tr></thead>
      <tbody>${o.items.map((i, n) => `
        <tr><td>${n + 1}</td><td>${esc(i.name)}<small>${esc(i.ta || '')}</small></td><td class="r">${fmtQty(i.qty, i.unit)}</td><td class="r">${rupee(i.price)}</td>
        <td class="r">${rupee(i.gross)}</td><td class="r">${i.disc ? `${rupee(i.disc)}<small>${i.discountPct}%</small>` : '—'}</td><td class="r">${rupee(i.net)}</td></tr>`).join('')}
      </tbody>
      <tfoot>
        <tr><td colspan="6" class="r">Subtotal</td><td class="r">${rupee(o.subtotal)}</td></tr>
        ${o.negotiation ? `<tr class="neg-line"><td colspan="6" class="r">Negotiated price (${o.negotiation.threadId}: ${rupee(o.negotiation.original)} → ${rupee(o.negotiation.amount)})</td><td class="r">−${rupee(round(o.negotiation.original - o.negotiation.amount, 2))}</td></tr>` : ''}
        <tr><td colspan="6" class="r">${o.negotiation ? 'Total discount' : 'Discount'}</td><td class="r">−${rupee(o.discount)}</td></tr>
        <tr class="grand"><td colspan="6" class="r">Total</td><td class="r">${rupee(o.total)}</td></tr>
      </tfoot>
    </table>
    <p class="bill-foot">Ordered by voice via Lalia · Thank you! நன்றி!</p>`;
  $('#billSpeak').dataset.sayOrder = o.id;
  $('#billPdf').dataset.billPdf = o.id;
  if (!$('#billDialog').open) $('#billDialog').showModal();
}

// ── Negotiations (summary; the full view is "Vendor discussions") ─
function renderNegotiations() {
  const s = S();
  const open = s.threads.filter(isOpen).sort((a, b) => (b.waitingSince ? 1 : 0) - (a.waitingSince ? 1 : 0) || (a.waitingSince || 0) - (b.waitingSince || 0) || b.updatedTs - a.updatedTs).slice(0, 6);
  const minute = Math.floor(Date.now() / 60000);
  memo('neg', JSON.stringify([open.map(t => [t.id, t.status, t.waitingSince, t.offers.length]), minute]), () => {
    $('#negSummary').innerHTML = open.length ? open.map(t => {
      const who = t.kind === 'supplier' ? (s.suppliers.find(x => x.id === t.supplierId) || { name: t.supplierId, avatar: '🚚' }) : cust(t.customerId);
      const o = activeOffer(t);
      const item = t.lines.length === 1 ? `${t.lines[0].name.replace(/\s*\(.*?\)/, '')} ${fmtQty(t.lines[0].qty, t.lines[0].unit)}` : `${t.lines.length} items`;
      return `
        <button class="neg-mini ${t.waitingSince ? 'waiting' : ''}" data-open-thread="${t.id}">
          <span class="nm-top"><strong>${who.avatar} ${esc(who.name)}</strong><span class="pill ${t.status.toLowerCase()}">${t.status}</span></span>
          <span class="nm-sub">${t.id} · ${esc(item)} · ${o ? (t.kind === 'supplier' ? `${rupee(o.rate)}/${t.lines[0].unit}` : rupee(o.amount)) : rupee(t.original)}</span>
          <span class="nm-sub">${t.waitingSince ? `<b class="warn-text">Waiting for you · ${timeAgo(t.waitingSince).replace(' ago', '')}</b>` : `Updated ${timeAgo(t.updatedTs)}`}</span>
        </button>`;
    }).join('') + '<button class="btn-ghost sm block" data-open-thread="">Open all discussions <i class="bi bi-arrow-right"></i></button>'
      : '<p class="empty">No open negotiations</p>';
  });
}

// ── Complaints ──────────────────────────────────────────────
const ISSUE_LABEL = { quality: 'Quality', late: 'Late delivery', wrong_item: 'Wrong item', missing: 'Missing item' };
function renderComplaints() {
  const s = S();
  const list = [...s.complaints].sort((a, b) => (a.status === 'Open' ? 0 : 1) - (b.status === 'Open' ? 0 : 1) || b.ts - a.ts).slice(0, 8);
  memo('cmp', JSON.stringify(list), () => {
    $('#complaintList').innerHTML = list.length ? list.map(c => {
      const cu = cust(c.customerId);
      const record = { order_id: c.order_id, items: c.items, issue_type: c.issue_type, severity: c.severity, customer_quote: c.quote };
      return `
        <div class="cmp sev-${c.severity}">
          <div class="req-top"><strong>${c.id}</strong><span class="pill sev">${c.severity}</span><span class="pill ${c.status.toLowerCase()}">${c.status}</span><span class="muted">${timeAgo(c.ts)}</span></div>
          <div class="req-cust">${cu.avatar} ${esc(cu.name)} · order ${c.order_id || '—'}</div>
          <div class="issues">${c.issues.map(i => `<span class="issue ${i.issue_type}">${ISSUE_LABEL[i.issue_type]}${i.items.length ? `: ${esc(i.items.join(', '))}` : ''}</span>`).join('')}</div>
          <blockquote>“${esc(c.quote)}”</blockquote>
          ${c.requested ? `<p class="req-meta">Customer wants: <b>${c.requested}</b></p>` : '<p class="req-meta muted">Waiting for the customer to choose Replace / Refund / Talk</p>'}
          <div class="cmp-btns">${['Replaced', 'Refunded', 'Closed'].map(st => `<button class="mini ${c.status === st ? 'primary' : ''}" data-cmp-status="${c.id}|${st}">${st}</button>`).join('')}
            ${c.status !== 'Open' ? `<button class="mini" data-cmp-status="${c.id}|Open">Reopen</button>` : ''}</div>
          <details><summary>Structured record</summary><pre>${esc(JSON.stringify(record, null, 2))}</pre></details>
        </div>`;
    }).join('') : '<p class="empty">No complaints 🎉</p>';
  });
}

// ── Notify list ─────────────────────────────────────────────
function renderNotify() {
  const s = S();
  const list = [...s.notifyList].sort((a, b) => (a.status === 'done') - (b.status === 'done') || b.ts - a.ts).slice(0, 10);
  memo('notify', JSON.stringify([list, s.products.map(p => p.stock > 0)]), () => {
    $('#notifyList').innerHTML = list.length ? list.map(n => {
      const c = cust(n.customerId);
      if (n.kind === 'restock') {
        const p = prod(n.productId);
        return `<div class="nt ${n.status}">
          <i class="bi bi-bell${n.status === 'waiting' ? '' : '-fill'}"></i>
          <div><strong>${esc(p?.name || n.productId)}</strong> for ${esc(c.name)}<small>${n.status === 'waiting' ? `Waiting for restock · stock ${p ? p.stock : 0}` : n.status === 'notified' ? 'Customer notified in chat' : 'Done'} · ${timeAgo(n.ts)}</small></div>
          ${n.status !== 'done' ? `<button class="mini" data-notify-done="${n.id}">Done</button>` : ''}
        </div>`;
      }
      return `<div class="nt enquiry ${n.status}">
        <i class="bi bi-question-circle"></i>
        <div><strong>Item enquiry: “${esc(n.text)}”</strong> from ${esc(c.name)}<small>${n.qty ? `${n.qty} ${n.unit || ''} · ` : ''}Not in catalogue · ${timeAgo(n.ts)}</small></div>
        ${n.status !== 'done' ? `<button class="mini" data-notify-done="${n.id}">Done</button>` : ''}
      </div>`;
    }).join('') : '<p class="empty">Nobody waiting</p>';
  });
}

// ── Stock ───────────────────────────────────────────────────
function renderStock() {
  const s = S();
  const q = $('#stockSearch').value.trim().toLowerCase();
  const lowOnly = $('#lowOnly').checked;
  const rows = s.products.filter(p => (!q || (p.name + ' ' + p.ta + ' ' + p.synonyms.join(' ')).toLowerCase().includes(q)) && (!lowOnly || p.stock <= p.lowAt));
  memo('stock', JSON.stringify([rows, q, lowOnly]), () => {
    $('#stockTable').innerHTML = `
      <thead><tr><th>Product</th><th>Category</th><th>Unit</th><th class="r">Price ₹</th><th class="r">Cost ₹</th><th class="r">Stock</th><th>Status</th><th>Incoming</th><th class="r">Sold today</th></tr></thead>
      <tbody>${rows.map(p => {
        const status = p.stock <= 0 ? '<span class="pill out">Out of stock</span>' : p.stock <= p.lowAt ? '<span class="pill low">Low</span>' : '<span class="pill ok">OK</span>';
        return `<tr class="${p.stock <= 0 ? 'row-out' : p.stock <= p.lowAt ? 'row-low' : ''}">
          <td><strong>${esc(p.name)}</strong> <span class="ta">${esc(p.ta)}</span></td>
          <td>${esc(p.category)}</td><td>${p.unit}</td>
          <td class="r"><input class="num" type="number" min="0" step="0.5" value="${p.price}" data-id="${p.id}" data-field="price" aria-label="Price of ${esc(p.name)}" /></td>
          <td class="r"><input class="num" type="number" min="0" step="0.5" value="${p.cost ?? ''}" data-id="${p.id}" data-field="cost" aria-label="Cost price of ${esc(p.name)}" /></td>
          <td class="r"><input class="num" type="number" min="0" step="0.25" value="${p.stock}" data-id="${p.id}" data-field="stock" aria-label="Stock of ${esc(p.name)}" /></td>
          <td>${status} <small class="muted">alert ≤ ${p.lowAt}</small></td>
          <td>${p.incoming ? `<span class="incoming"><i class="bi bi-truck"></i> ${fmtQty(p.incoming, p.unit)}${p.incomingDate ? ` · ${p.incomingDate}` : ''}</span> <button class="mini" data-receive="${p.id}">Receive</button>` : '<span class="muted">—</span>'}</td>
          <td class="r">${soldToday(p.id)}</td>
        </tr>`;
      }).join('')}</tbody>`;
  });
}

function soldToday(pid) {
  const today = startOfToday();
  const p = prod(pid);
  const q = S().orders.filter(o => o.ts >= today).reduce((a, o) => a + o.items.filter(i => i.productId === pid).reduce((x, i) => x + i.qty, 0), 0);
  return q ? fmtQty(round(q, 3), p.unit) : '—';
}

// ── Catalogue ───────────────────────────────────────────────
function renderCatalogue() {
  const s = S();
  const q = $('#catSearch').value.trim().toLowerCase();
  const rows = s.products.filter(p => !q || (p.name + ' ' + p.ta + ' ' + p.synonyms.join(' ') + ' ' + p.category).toLowerCase().includes(q));
  memo('cat', JSON.stringify([rows, q]), () => {
    $('#catTable').innerHTML = `
      <thead><tr><th>Product</th><th>Local names / synonyms</th><th>Category</th><th class="r">Price</th><th class="r">Stock</th><th>Discount rules</th><th></th></tr></thead>
      <tbody>${rows.map(p => `
        <tr>
          <td><strong>${esc(p.name)}</strong><br /><span class="ta">${esc(p.ta)}</span>${p.needsLocalNames ? ' <span class="pill low" title="Added from the inventory software: add the Tamil name and local names so Lalia understands it when spoken">Needs local names</span>' : ''}</td>
          <td><div class="chips">${p.synonyms.slice(0, 8).map(x => `<span class="chip">${esc(x)}</span>`).join('')}${p.synonyms.length > 8 ? `<span class="chip muted">+${p.synonyms.length - 8}</span>` : ''}</div></td>
          <td>${esc(p.category)}</td>
          <td class="r">${rupee(p.price)}/${p.unit}</td>
          <td class="r">${fmtQty(p.stock, p.unit)}</td>
          <td>${p.discountRules.length ? p.discountRules.map(r => `${fmtQty(r.minQty, p.unit)}+ <b>${r.pct}%</b>`).join(', ') + '<br />' : ''}${p.maxDiscount ? `<small class="muted">auto ≤ ${guard(p).autoPct}% · max ${p.maxDiscount}% · min ${rupee(guard(p).minPrice)}</small>` : '<span class="muted">—</span>'}</td>
          <td><button class="mini" data-edit-product="${p.id}"><i class="bi bi-pencil"></i> Edit</button></td>
        </tr>`).join('')}</tbody>`;
  });
}

export function openProduct(id) {
  editingId = id;
  const p = id ? prod(id) : { name: '', ta: '', synonyms: [], category: '', unit: 'kg', price: 0, stock: 0, lowAt: 5, defaultQty: 1, discountRules: [], maxDiscount: 0, minPrice: null, autoPct: null, cost: null };
  const f = $('#productForm');
  $('#productFormTitle').textContent = id ? `Edit ${p.name}` : 'Add product';
  f.name.value = p.name; f.ta.value = p.ta; f.synonyms.value = p.synonyms.join(', ');
  f.category.value = p.category; f.unit.value = p.unit; f.price.value = p.price; f.stock.value = p.stock;
  f.lowAt.value = p.lowAt; f.defaultQty.value = p.defaultQty;
  f.rules.value = p.discountRules.map(r => `${r.minQty}:${r.pct}`).join(', ');
  f.maxDiscount.value = p.maxDiscount;
  f.minPrice.value = p.minPrice ?? '';
  f.minPrice.placeholder = id ? `auto: ${guard(p).minPrice}` : 'price × (1 − max %)';
  f.autoPct.value = p.autoPct ?? '';
  f.autoPct.placeholder = id ? `auto: ${guard(p).autoPct}` : 'best bulk rule';
  f.cost.value = p.cost ?? '';
  $('#deleteProductBtn').hidden = !id;
  $('#categories').innerHTML = [...new Set(S().products.map(x => x.category))].map(c => `<option value="${esc(c)}"></option>`).join('');
  $('#productDialog').showModal();
}

function saveProduct(e) {
  e.preventDefault();
  const f = e.target;
  const rules = f.rules.value.split(',').map(x => x.trim()).filter(Boolean).map(x => {
    const [m, pct] = x.split(':').map(Number);
    return { minQty: m, pct };
  }).filter(r => r.minQty > 0 && r.pct > 0).sort((a, b) => a.minQty - b.minQty);
  const patch = {
    name: f.name.value.trim(), ta: f.ta.value.trim(),
    synonyms: f.synonyms.value.split(',').map(x => x.trim().toLowerCase()).filter(Boolean),
    category: f.category.value.trim(), unit: f.unit.value, price: Number(f.price.value), stock: Number(f.stock.value),
    lowAt: Number(f.lowAt.value) || 0, defaultQty: Number(f.defaultQty.value) || 1,
    discountRules: rules, maxDiscount: Number(f.maxDiscount.value) || 0,
    minPrice: f.minPrice.value === '' ? null : Number(f.minPrice.value),
    autoPct: f.autoPct.value === '' ? null : Number(f.autoPct.value),
    cost: f.cost.value === '' ? null : Number(f.cost.value),
  };
  if (!patch.synonyms.length) patch.synonyms = [patch.name.toLowerCase()];
  if (editingId) engine.updateProduct(editingId, patch);
  else {
    const id = patch.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now().toString(36).slice(-3);
    store.update(s => { s.products.push({ id, step: { kg: 0.25, L: 0.5 }[patch.unit] || 1, packSize: null, packUnit: null, substitutes: [], ...patch }); });
  }
  $('#productDialog').close();
  toast(`${patch.name} saved`);
}

function deleteProduct() {
  if (!editingId) return;
  const p = prod(editingId);
  if (!confirm(`Delete ${p.name} from the catalogue?`)) return;
  store.update(s => { s.products = s.products.filter(x => x.id !== editingId); });
  $('#productDialog').close();
  toast(`${p.name} deleted`);
}
