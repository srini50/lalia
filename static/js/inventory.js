// inventory.js — Orders → Stock: keep Lalia's products matched with the shop's billing /
// inventory software (Tally, Vyapar, Marg, GoFrugal …).
//
// "Sync from inventory" runs the export set in .env (INVENTORY_SOURCE); "Import file" uploads a
// CSV / XLSX / JSON export. The report shows matched / updated / added / unmatched and the
// changes held for review (unit mismatch, price change above 20%, a name that only looks like
// one of ours), each with Accept / Keep ours.

import { api, idempotencyKey } from './api.js';
import * as store from './store.js';
import { $, esc, toast } from './utils.js';

let runs = [];
let busy = false;
let configured = false;
let openRun = null;

export async function init() {
  const el = $('#invPanel');
  if (!el) return;
  el.addEventListener('click', onClick);
  el.addEventListener('change', onFile);
  try {
    const h = await api('/api/v1/health');
    configured = !!h.inventory_sync?.configured;
  } catch { /* offline */ }
  await refresh();
}

async function refresh() {
  try {
    runs = (await api('/api/v1/inventory/sync-runs?limit=200')).data.reverse();
    if (openRun) openRun = runs.find(r => r.id === openRun.id) || runs[0] || null;
    else openRun = runs[0] || null;
  } catch (e) {
    runs = [];
  }
  render();
}

const when = iso => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');
const SOURCE = { configured: 'inventory software', upload: 'uploaded file', scheduled: 'automatic sync' };

function render() {
  const el = $('#invPanel');
  const last = runs.find(r => r.status !== 'running');
  const r = openRun;
  el.innerHTML = `
    <div class="inv-head">
      <div>
        <h3><i class="bi bi-arrow-repeat"></i> Matched with your inventory software</h3>
        <p class="muted">${last ? `Last sync ${when(last.finished_at)} · ${esc(SOURCE[last.source] || last.source)}${last.file_name ? ` (${esc(last.file_name)})` : ''}` : 'Not synced yet. Prices, cost and stock come from your billing software (Tally, Vyapar, Marg, GoFrugal).'}</p>
      </div>
      <div class="inv-actions">
        <button class="btn-primary sm" data-inv="sync" ${busy || !configured ? 'disabled' : ''} title="${configured ? 'Read the export set in INVENTORY_SOURCE' : 'Set INVENTORY_SOURCE in .env to sync directly'}"><i class="bi bi-arrow-repeat"></i> Sync from inventory</button>
        <label class="btn-ghost sm ${busy ? 'disabled' : ''}"><i class="bi bi-upload"></i> Import file<input type="file" id="invFile" accept=".csv,.xlsx,.json,.txt" hidden ${busy ? 'disabled' : ''}></label>
      </div>
    </div>
    ${!configured ? '<p class="inv-note muted">Direct sync: inventory source not set (INVENTORY_SOURCE in .env). You can still import an export file, e.g. <code>data/inventory_sample.csv</code>.</p>' : ''}
    ${busy ? '<p class="inv-note">Matching items…</p>' : ''}
    ${r ? report(r) : ''}`;
}

function report(r) {
  const pending = r.review.filter(i => i.status === 'pending');
  const done = r.review.filter(i => i.status !== 'pending');
  const stat = (n, label, cls = '') => `<div class="inv-stat ${cls}"><b>${n}</b><span>${label}</span></div>`;
  return `
    <div class="inv-report">
      <div class="inv-stats">
        ${stat(r.matched, 'matched')}${stat(r.updated, 'updated')}${stat(r.added, 'added', r.added ? 'new' : '')}
        ${stat(r.unmatched.length, 'not in inventory', r.unmatched.length ? 'warn' : '')}${stat(r.needs_review, 'needs review', r.needs_review ? 'warn' : '')}
        ${r.errors.length ? stat(r.errors.length, 'rows skipped', 'warn') : ''}
      </div>
      ${r.status === 'failed' ? `<p class="inv-note warn-text">Sync failed: ${esc(r.errors[0]?.issue || 'unknown error')}</p>` : ''}
      ${pending.length ? `
        <div class="inv-review">
          <div class="inv-review-head"><strong>Check before applying</strong>${pending.length > 1 ? `<button class="mini" data-inv="accept-all">Accept all ${pending.length}</button>` : ''}</div>
          ${pending.map(i => `
            <div class="inv-item">
              <span class="pill ${i.kind === 'match' ? 'ok' : 'low'}">${{ unit: 'Unit', price: 'Price', cost: 'Cost', match: 'Same item?' }[i.kind]}</span>
              <span>${esc(i.reason)}</span>
              <span class="inv-btns">
                <button class="mini primary" data-inv="accept" data-item="${i.id}">${i.kind === 'match' ? 'Yes, same item' : 'Accept'}</button>
                <button class="mini" data-inv="reject" data-item="${i.id}">${i.kind === 'match' ? 'No, add as new' : 'Keep ours'}</button>
              </span>
            </div>`).join('')}
        </div>` : ''}
      ${r.unmatched.length ? `<details class="inv-more"><summary>${r.unmatched.length} Lalia products not in this export (kept, never deleted)</summary><p>${r.unmatched.map(u => esc(u.name)).join(', ')}</p></details>` : ''}
      ${r.added ? `<p class="inv-note">New items from the inventory are marked <span class="pill low">Needs local names</span> in the Catalogue tab: add the Tamil name and local names so Lalia understands them when spoken.</p>` : ''}
      ${done.length ? `<details class="inv-more"><summary>${done.length} decided</summary><p>${done.map(i => `${esc(i.name)}: ${esc(i.kind)} ${i.status}`).join(' · ')}</p></details>` : ''}
      ${r.errors.length ? `<details class="inv-more"><summary>Rows skipped</summary><p>${r.errors.map(e => `${e.line ? 'Line ' + e.line + ': ' : ''}${esc(e.name ? e.name + ' — ' : '')}${esc(e.issue)}`).join('<br>')}</p></details>` : ''}
      ${runs.length > 1 ? `<details class="inv-more"><summary>Earlier syncs</summary><p>${runs.slice(1, 8).map(x => `<a href="#" data-inv="open" data-run="${x.id}">${when(x.finished_at || x.started_at)}</a> · ${esc(x.status)} · ${x.updated} updated, ${x.added} added`).join('<br>')}</p></details>` : ''}
    </div>`;
}

async function work(fn, okMsg) {
  if (busy) return;
  busy = true;
  render();
  try {
    const r = await fn();
    openRun = r;
    toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
  } catch (e) {
    toast(e.message || 'Inventory sync failed');
  } finally {
    busy = false;
    await refresh();
    await store.refresh();       // prices and stock changed on the server: reload the state
  }
}

const summary = r => `Inventory: ${r.matched} matched, ${r.updated} updated, ${r.added} added${r.needs_review ? `, ${r.needs_review} to check` : ''}`;

function onClick(e) {
  const b = e.target.closest('[data-inv]');
  if (!b) return;
  e.preventDefault();
  const act = b.dataset.inv;
  if (act === 'sync') work(() => api('/api/v1/inventory/sync-runs', { method: 'POST', body: {}, idempotency: idempotencyKey() }), summary);
  else if (act === 'open') { openRun = runs.find(r => r.id === b.dataset.run) || openRun; render(); }
  else if (act === 'accept' || act === 'reject' || act === 'accept-all') {
    const items = act === 'accept-all' ? openRun.review.filter(i => i.status === 'pending').map(i => i.id) : [b.dataset.item];
    work(() => api(`/api/v1/inventory/sync-runs/${openRun.id}/decisions`, { method: 'POST', body: { items, action: act === 'reject' ? 'reject' : 'accept' } }),
      act === 'reject' ? 'Kept your value' : 'Applied');
  }
}

function onFile(e) {
  if (e.target.id !== 'invFile' || !e.target.files.length) return;
  const f = e.target.files[0];
  const fd = new FormData();
  fd.append('file', f);
  e.target.value = '';
  work(() => api('/api/v1/inventory/imports', { method: 'POST', body: fd, idempotency: idempotencyKey(), timeout: 60000 }), summary);
}
