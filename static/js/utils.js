// utils.js — small shared helpers (formatting, DOM, fuzzy matching).

export const DAY = 86400000;

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const round = (n, d = 2) => Math.round((Number(n) + Number.EPSILON) * 10 ** d) / 10 ** d;

export function rupee(n) {
  const v = round(n, 2);
  return '₹' + v.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
}

export function fmtNum(n) {
  const v = round(n, 3);
  const map = { 0.25: '¼', 0.5: '½', 0.75: '¾' };
  return map[v] || String(v);
}

/** Human quantity in the product's unit: 0.25 kg → "250 g", 6 nos → "6 nos". */
export function fmtQty(qty, unit) {
  if (unit === 'kg' && qty < 1) return `${round(qty * 1000, 0)} g`;
  if (unit === 'L' && qty < 1) return `${round(qty * 1000, 0)} ml`;
  const labels = { kg: 'kg', L: 'L', nos: 'nos', g: 'g', ml: 'ml', dozen: 'dozen', packet: qty === 1 ? 'packet' : 'packets', bunch: qty === 1 ? 'bunch' : 'bunches' };
  return `${fmtNum(qty)} ${labels[unit] ?? unit}`;
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

export function similarity(a, b) {
  if (a === b) return 1;
  const m = Math.max(a.length, b.length);
  return m ? 1 - levenshtein(a, b) / m : 1;
}

export const uid = (p = 'id') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function clock(ts) {
  return new Date(ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

export function dateTime(ts) {
  return new Date(ts).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const isTamilScript = s => /[஀-௿]/.test(s);

/** Escape text and underline the parts the speech service was unsure about. */
export function markUnclear(text, parts) {
  let html = esc(text);
  for (const p of parts || []) {
    const q = esc(String(p).replace(/[.,!?]+$/, '').trim());
    if (q) html = html.replace(q, `<mark class="unclear" title="Unclear audio: Lalia asked to repeat this part">${q}</mark>`);
  }
  return html;
}

let toastTimer = null;
export function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}
