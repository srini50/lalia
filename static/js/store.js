// store.js — the shared state, kept on the server (SQLite) and cached on this device.
//
// Same API as before (load, get, update, quiet, subscribe, reset, product, customer,
// thread), so page modules don't change. What changed underneath:
//   • load() is async: it reads GET /api/v1/state (with a revision number).
//   • update()/quiet() save to the server, debounced 300 ms (PUT /api/v1/state).
//   • A stale revision (another tab, an inventory sync) returns 409 with the current
//     state; local changes are merged onto it record by record and saved again.
//   • localStorage is only an offline cache: when the server can't be reached the
//     page keeps working, shows "Offline: changes saved on this device" and retries.
//   • Other tabs stay in sync through the `storage` event and a 10 s revision poll.

import { SEED_PRODUCTS, SEED_CUSTOMERS, seedHistory } from './catalogue.js';
import { seedNegotiations } from './negotiation.js';
import { SEED_VENDORS, seedPurchasing } from './purchasing.js';
import { api } from './api.js';

const KEY = 'lalia-state-v2';
const VERSION = 5;
const URL = '/api/v1/state';
const ARRAYS = ['products', 'customers', 'suppliers', 'orders', 'complaints', 'threads', 'pos', 'calls', 'ledger', 'notifyList'];
const SAVE_DELAY = 300;
const POLL_MS = 10000;

let state = null;
let revision = 0;
let base = null;          // JSON of the last state the server confirmed (for merging)
let dirty = false;        // local changes not yet saved on the server
let pushing = null;       // promise of the save in flight
let again = false;
let timer = null;
let retryTimer = null;
let retryMs = 2000;
let pollTimer = null;
let net = { online: true, saving: false, error: null };
const subs = new Set();
const netSubs = new Set();

/** The demo data built on this device (used only when the server can't be reached). */
export function localSeed() {
  const products = JSON.parse(JSON.stringify(SEED_PRODUCTS));
  const orders = seedHistory(products);
  const neg = seedNegotiations(products, orders);
  const pur = seedPurchasing(products, orders);
  return {
    version: VERSION,
    products,
    customers: JSON.parse(JSON.stringify(SEED_CUSTOMERS)),
    suppliers: JSON.parse(JSON.stringify(SEED_VENDORS)),   // vendors (wholesalers, distributors)
    orders,
    complaints: [],
    threads: neg.threads,    // price negotiations (customers and suppliers), never deleted
    pos: pur.pos,            // purchase orders, with every locked version
    calls: pur.calls,        // vendor call transcripts, never deleted
    ledger: pur.ledger,      // credit book: customer kadan and vendor payables
    notifyList: [],          // {kind:'restock'|'enquiry', ...}
    sessions: {},            // customerId -> { messages, draft }
    seq: { order: 1000, complaint: 0, notify: 0, ...neg.seq, ...pur.seq },
    settings: { lang: 'tanglish', customerId: 'lakshmi', vendorId: 'murugan', muted: false, asrLang: 'ta-IN', lastSeenDash: Date.now() },
  };
}

// ── Offline cache ───────────────────────────────────────────
function readCache() {
  try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
}
function writeCache() {
  try { localStorage.setItem(KEY, JSON.stringify({ revision, dirty, base, state })); } catch (e) { console.warn('Could not cache state', e); }
}

function setNet(patch) {
  const next = { ...net, ...patch };
  if (next.online === net.online && next.saving === net.saving && next.error === net.error) return;
  net = next;
  netSubs.forEach(fn => { try { fn(net); } catch (e) { console.error(e); } });
}
/** Connection status: {online, saving, error}. */
export const status = () => net;
export function onStatus(fn) { netSubs.add(fn); return () => netSubs.delete(fn); }

function adopt(r) {
  state = r.state;
  revision = r.revision;
  base = JSON.stringify(r.state);
  dirty = false;
}

// ── Load ────────────────────────────────────────────────────
export async function load() {
  const c = readCache();
  try {
    const r = await api(URL);
    if (c && c.dirty && c.base && c.state?.version === VERSION) {
      // Changes made offline (or in the last 300 ms before leaving a page): keep them
      // and let the save merge them onto the server's state.
      state = c.state; base = c.base; revision = c.revision; dirty = true;
    } else {
      adopt(r);
    }
    setNet({ online: true, error: null });
  } catch (e) {
    if (c?.state?.version === VERSION) {
      state = c.state; revision = c.revision || 0; base = c.base || null; dirty = !!c.dirty;
    } else {
      state = localSeed(); revision = 0; base = null; dirty = false;
    }
    setNet({ online: false, error: e.message });
    scheduleRetry();
  }
  if (!state || state.version !== VERSION) { state = localSeed(); base = null; dirty = false; }
  writeCache();
  startPoll();
  if (dirty) schedule(0);
  return state;
}

export const get = () => state;
export const currentRevision = () => revision;

function emit() { subs.forEach(fn => { try { fn(state); } catch (e) { console.error(e); } }); }

function changed() {
  dirty = true;
  writeCache();
  schedule(SAVE_DELAY);
}

let depth = 0;
/** Mutate state inside fn; saves and notifies subscribers once (nested calls are merged). */
export function update(fn) {
  depth++;
  let result;
  try { result = fn(state); } finally { depth--; }
  if (depth === 0) { changed(); emit(); }
  return result;
}

/** Save without re-rendering (e.g. marking a message as spoken). */
export function quiet(fn) { fn(state); changed(); }

/** Kept for older callers: saving is automatic. */
export function save() { changed(); }

export function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }

// ── Save to the server ──────────────────────────────────────
function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(push, ms);
}

async function push() {
  if (pushing) { again = true; return pushing; }
  if (!dirty) return;
  const sent = JSON.stringify(state);
  setNet({ saving: true });
  pushing = (async () => {
    try {
      const r = await api(URL, { method: 'PUT', body: { revision, state: JSON.parse(sent) } });
      revision = r.revision;
      base = sent;
      dirty = JSON.stringify(state) !== sent;   // changed again while saving
      retryMs = 2000;
      setNet({ online: true, saving: false, error: null });
    } catch (e) {
      if (e.status === 409 && e.data?.state) {
        merge(e.data);
        again = true;
        setNet({ online: true, saving: false });
      } else if (e.status && e.status < 500 && e.status !== 429) {
        console.warn('State not saved:', e.message, e.details);
        dirty = false;   // the server refused this state; keep the page usable
        setNet({ online: true, saving: false, error: e.message });
      } else {
        setNet({ online: false, saving: false, error: e.message });
        scheduleRetry();
      }
    } finally {
      writeCache();
      pushing = null;
      if (again) { again = false; schedule(0); }
    }
  })();
  return pushing;
}

/** Wait until local changes are on the server (tests, before navigation). */
export async function flush() {
  clearTimeout(timer);
  for (let i = 0; i < 5 && (dirty || pushing); i++) await (pushing || push());
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(async () => {
    retryMs = Math.min(retryMs * 2, 30000);
    try {
      const r = await api(URL + '/revision');
      setNet({ online: true, error: null });
      retryMs = 2000;
      if (dirty) schedule(0);
      else if (r.revision !== revision) { adopt(await api(URL)); writeCache(); emit(); }
    } catch { scheduleRetry(); }
  }, retryMs);
}

// ── Merge local changes onto a newer server state ──────────
const byId = list => new Map((list || []).map(x => [x?.id, x]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function merge({ state: theirs, revision: rev }) {
  const b = base ? JSON.parse(base) : null;
  if (!b) { adopt({ state: theirs, revision: rev }); emit(); return; }
  const mine = state;
  const out = theirs;
  for (const k of ARRAYS) {
    const bm = byId(b[k]);
    const mm = byId(mine[k]);
    const list = out[k] || (out[k] = []);
    const idx = new Map(list.map((x, i) => [x?.id, i]));
    for (const item of mine[k] || []) {
      const was = bm.get(item?.id);
      if (was && same(was, item)) continue;            // untouched here
      if (idx.has(item.id)) list[idx.get(item.id)] = item;
      else list.push(item);
    }
    for (const [id, was] of bm) {                       // removed here, unchanged there
      if (!mm.has(id) && idx.has(id) && same(list[idx.get(id)], was)) list.splice(list.findIndex(x => x?.id === id), 1);
    }
  }
  out.sessions = out.sessions || {};
  for (const [cid, sess] of Object.entries(mine.sessions || {})) {
    if (!same(sess, b.sessions?.[cid])) out.sessions[cid] = sess;
  }
  out.settings = out.settings || {};
  for (const [k, v] of Object.entries(mine.settings || {})) if (!same(v, b.settings?.[k])) out.settings[k] = v;
  out.seq = out.seq || {};
  for (const [k, v] of Object.entries(mine.seq || {})) out.seq[k] = Math.max(Number(v) || 0, Number(out.seq[k]) || 0);
  state = out;
  revision = rev;
  base = JSON.stringify(theirs);
  dirty = true;
  emit();
}

// ── Keep tabs in sync ───────────────────────────────────────
function startPoll() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    if (pushing || dirty) return;
    try {
      const r = await api(URL + '/revision');
      setNet({ online: true });
      if (r.revision !== revision && !dirty && !pushing) {
        adopt(await api(URL));
        writeCache();
        emit();
      }
    } catch (e) {
      setNet({ online: false, error: e.message });
    }
  }, POLL_MS);
}

window.addEventListener('storage', e => {
  if (e.key !== KEY || !e.newValue || dirty || pushing) return;
  try {
    const c = JSON.parse(e.newValue);
    if (c.dirty || !c.state || c.revision === revision) return;
    state = c.state; revision = c.revision; base = c.base; dirty = false;
    emit();
  } catch { /* ignore partial writes */ }
});

window.addEventListener('pagehide', () => { if (dirty) writeCache(); });

/** Save local changes, then reload the server's state (e.g. after an inventory sync). */
export async function refresh() {
  try { await flush(); } catch { /* offline: keep local */ }
  try {
    adopt(await api(URL));
    setNet({ online: true, error: null });
    writeCache();
    emit();
  } catch (e) {
    setNet({ online: false, error: e.message });
  }
  return state;
}

// ── Reset ───────────────────────────────────────────────────
/** Re-seed the demo (server: one transaction). */
export async function reset() {
  clearTimeout(timer);
  if (pushing) { try { await pushing; } catch { /* ignore */ } }
  try {
    adopt(await api(URL + '/reset', { method: 'POST', body: {} }));
    setNet({ online: true, error: null });
  } catch (e) {
    state = localSeed(); revision = 0; base = null; dirty = false;
    setNet({ online: false, error: e.message });
  }
  writeCache();
  emit();
  return state;
}

export const product = id => state.products.find(p => p.id === id);
export const customer = id => state.customers.find(c => c.id === id);
export const thread = id => state.threads.find(t => t.id === id);
