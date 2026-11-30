// parser.js — rule-based order understanding (the offline fallback).
//
// parseOrder(text, products) returns
//   { items: [{status:'ok'|'clarify'|'unknown', productId, candidates, raw, qty,
//              rawQty, rawUnit, conf, assumed}], ignored: [...], source: 'rules' }
// nlu.js can swap in an LLM that returns the same shape.

import { LEX, WEAK_NUMBERS, isLexical } from './lexicon.js';
import { similarity, round } from './utils.js';

export const ACCEPT = 0.8;     // at or above: take the match
export const CLARIFY = 0.7;    // between CLARIFY and ACCEPT: ask the customer; below: unknown item
const GAP = 0.1;               // two candidates closer than this: ambiguous, ask

export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/½/g, ' 0.5 ').replace(/¼/g, ' 0.25 ').replace(/¾/g, ' 0.75 ')
    .replace(/(\d+)\s*\/\s*(\d+)/g, (_, a, b) => ` ${round(a / b, 3)} `)
    .replace(/(\d)\s*%/g, '$1 percent')
    .replace(/(\d)([^\d\s.,])/g, '$1 $2')
    .replace(/[,;!?|\n]+/g, ' , ')
    .replace(/\.(?!\d)/g, ' , ')
    .replace(/[^\p{L}\p{M}\p{N}\s,.&]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const tokens = text => normalize(text).split(' ').filter(Boolean);

/** Rough phonetic key for romanised Tamil: thakkali ≈ takali ≈ thakali. */
export function phoneticKey(w) {
  if (/[^\x00-\x7f]/.test(w)) return w;
  return w
    .replace(/th/g, 't').replace(/dh/g, 'd').replace(/zh/g, 'l').replace(/sh/g, 's')
    .replace(/ph/g, 'f').replace(/kh/g, 'k').replace(/gh/g, 'g').replace(/ch/g, 'c')
    .replace(/w/g, 'v').replace(/ee/g, 'i').replace(/oo/g, 'u')
    .replace(/(.)\1+/g, '$1')
    .replace(/[aeiouy]+$/, '');
}

// ── Synonym index (rebuilt only when the catalogue changes) ──
let cache = { sig: null };
function index(products) {
  const sig = products.map(p => `${p.id}:${p.name}:${p.ta}:${p.synonyms.join('|')}`).join(';');
  if (cache.sig === sig) return cache;
  const exact = new Map();
  const entries = [];
  for (const p of products) {
    const phrases = new Set([p.name, p.ta, ...p.synonyms].filter(Boolean).map(s => normalize(s)).filter(Boolean));
    for (const ph of phrases) {
      if (!exact.has(ph)) exact.set(ph, new Set());
      exact.get(ph).add(p.id);
      const parts = ph.split(' ');
      entries.push({ phrase: ph, n: parts.length, key: parts.map(phoneticKey).join(' '), pid: p.id });
    }
  }
  cache = { sig, exact, entries };
  return cache;
}

function exactLookup(idx, toks) {
  const ph = toks.join(' ');
  if (idx.exact.has(ph)) return [...idx.exact.get(ph)];
  const last = toks[toks.length - 1];
  for (const suf of LEX.SUFFIXES) {
    if (last.length > suf.length + 2 && last.endsWith(suf)) {
      const ph2 = [...toks.slice(0, -1), last.slice(0, -suf.length)].join(' ');
      if (idx.exact.has(ph2)) return [...idx.exact.get(ph2)];
    }
  }
  return null;
}

function fuzzyLookup(idx, toks) {
  const ph = toks.join(' ');
  const key = toks.map(phoneticKey).join(' ');
  const best = new Map();
  for (const e of idx.entries) {
    if (e.n !== toks.length || Math.abs(e.phrase.length - ph.length) > 4) continue;
    const s = Math.max(similarity(ph, e.phrase), similarity(key, e.key) * 0.96);
    if (s > (best.get(e.pid) || 0)) best.set(e.pid, s);
  }
  return [...best].map(([pid, score]) => ({ pid, score: round(score, 3) })).sort((a, b) => b.score - a.score);
}

/** Classify every token: num / frac / unit / product / sep / stop / word. */
export function tag(text, products) {
  const idx = index(products);
  const toks = tokens(text);
  const out = [];
  for (let i = 0; i < toks.length;) {
    const t = toks[i];
    const next = toks[i + 1];
    if (t === ',' || LEX.SEPARATORS.has(t)) { out.push({ type: 'sep', raw: t }); i++; continue; }
    if (/^\d+(\.\d+)?$/.test(t)) { out.push({ type: 'num', value: parseFloat(t), raw: t }); i++; continue; }
    if (WEAK_NUMBERS.has(t)) {
      if (next && LEX.UNITS.has(next)) out.push({ type: 'num', value: 1, raw: t });
      else out.push({ type: 'stop', raw: t });
      i++; continue;
    }
    if (LEX.NUMBERS.has(t)) { out.push({ type: 'num', value: LEX.NUMBERS.get(t), raw: t }); i++; continue; }
    if (LEX.FRACTIONS.has(t)) { out.push({ type: 'frac', value: LEX.FRACTIONS.get(t), raw: t }); i++; continue; }
    if (LEX.UNITS.has(t)) { out.push({ type: 'unit', unit: LEX.UNITS.get(t), raw: t }); i++; continue; }

    // Longest exact synonym match first ("aavin paal" before "paal").
    let hit = null;
    for (let n = Math.min(3, toks.length - i); n >= 1; n--) {
      const sl = toks.slice(i, i + n);
      if (sl.includes(',')) continue;
      const ids = exactLookup(idx, sl);
      if (ids) { hit = { ids, n, raw: sl.join(' ') }; break; }
    }
    if (hit) {
      out.push({ type: 'product', ids: hit.ids, conf: hit.ids.length > 1 ? 0.7 : 1, clarify: hit.ids.length > 1, raw: hit.raw });
      i += hit.n; continue;
    }
    if (isLexical(t)) { out.push({ type: 'stop', raw: t }); i++; continue; }

    // Fuzzy: misspelled or misheard product names.
    let fz = null;
    if (next && next !== ',' && !isLexical(next) && !/^\d/.test(next)) {
      const c = fuzzyLookup(idx, [t, next]);
      if (c[0] && c[0].score >= 0.85) fz = { cands: c, n: 2, raw: `${t} ${next}` };
    }
    if (!fz && t.length >= 3 && !/^\d/.test(t)) {
      const c = fuzzyLookup(idx, [t]);
      if (c[0] && c[0].score >= CLARIFY) fz = { cands: c, n: 1, raw: t };
    }
    if (fz) {
      const [a, b] = fz.cands;
      const close = b && b.score >= CLARIFY && a.score - b.score < GAP;
      out.push({
        type: 'product',
        ids: close ? [a.pid, b.pid] : [a.pid],
        conf: a.score,
        clarify: close || a.score < ACCEPT,
        raw: fz.raw,
      });
      i += fz.n; continue;
    }
    out.push({ type: 'word', raw: t });
    i++;
  }
  return out;
}

/** Convert "kaal kilo" / "rendu packet" / "oru dozen" into the product's own unit. */
export function resolveQty(rawQty, rawUnit, p) {
  if (rawQty == null && !rawUnit) return { qty: p.defaultQty, assumed: true };
  const q = rawQty == null ? 1 : rawQty;
  if (!rawUnit || rawUnit === p.unit) return { qty: round(q, 3) };
  const base = { kg: ['g', 1000], g: ['g', 1], L: ['ml', 1000], ml: ['ml', 1] };
  const u = rawUnit;
  if (p.unit === 'kg' && (u === 'g')) return { qty: round(q / 1000, 3) };
  if (p.unit === 'L' && u === 'ml') return { qty: round(q / 1000, 3) };
  if (p.unit === 'L' && u === 'packet') return { qty: round(q * (p.packSize || 1), 3) };
  if (p.unit === 'nos' && u === 'dozen') return { qty: q * 12 };
  if (p.unit === 'dozen' && u === 'nos') return { qty: round(q / 12, 2) };
  if (p.unit === 'bunch' && u === 'nos') return { qty: q };
  if (p.unit === 'packet' && p.packSize && base[u] && base[p.packUnit] && base[u][0] === base[p.packUnit][0]) {
    const want = q * base[u][1];
    const pack = p.packSize * base[p.packUnit][1];
    return { qty: Math.max(1, Math.round(want / pack)) };
  }
  if (p.unit === 'packet' && (u === 'nos')) return { qty: q };
  // Market units: "oru moota" (one sack), "rendu petti" (two boxes).
  if (u === 'sack' && p.sackQty) return { qty: round(q * p.sackQty, 3), converted: `${q} sack${q === 1 ? '' : 's'} = ${round(q * p.sackQty, 3)} ${p.unit}` };
  if (u === 'box' && p.boxQty) return { qty: round(q * p.boxQty, 3), converted: `${q} box${q === 1 ? '' : 'es'} = ${round(q * p.boxQty, 3)} ${p.unit}` };
  return { qty: round(q, 3), mismatch: true };
}

export function parseOrder(text, products) {
  const tags = tag(text, products);
  const segs = [[]];
  for (const t of tags) t.type === 'sep' ? segs.push([]) : segs[segs.length - 1].push(t);

  const raw = [];
  const ignored = [];

  for (const seg of segs) {
    if (!seg.length) continue;
    let pq = null, pu = null, open = null, postfix = false, prev = null;
    let words = [];
    const segItems = [];
    const loose = [];
    const pending = () => pq != null || pu != null;
    const take = it => { it.rawQty = pq; it.rawUnit = pu; pq = null; pu = null; };
    const flush = () => {
      if (!words.length) return;
      const w = words.join(' ');
      words = [];
      if (pending()) { const it = { kind: 'unknown', raw: w }; take(it); segItems.push(it); }
      else loose.push(w);
    };

    for (const t of seg) {
      if (t.type !== 'word') flush();
      switch (t.type) {
        case 'num':
          if (prev && prev.type === 'product' && open && !pending()) postfix = true;
          if (pq != null && pu == null && Number.isInteger(pq) && pq >= 20 && pq % 10 === 0 && t.value < 10) pq += t.value;
          else pq = t.value;
          break;
        case 'frac':
          if (pq != null && pu == null && Number.isInteger(pq)) pq += t.value;
          else { if (prev && prev.type === 'product' && open && !pending()) postfix = true; pq = t.value; }
          break;
        case 'unit':
          if (prev && prev.type === 'product' && open && !pending()) postfix = true;
          pu = t.unit;
          break;
        case 'product': {
          const it = { kind: 'product', tag: t, raw: t.raw, rawQty: null, rawUnit: null };
          if (pending()) {
            if (postfix && open) { take(open); segItems.push(it); open = it; }
            else { take(it); segItems.push(it); open = null; }
          } else { segItems.push(it); open = it; }
          break;
        }
        case 'word': words.push(t.raw); break;
        default: break;
      }
      prev = t;
    }
    flush();
    if (pending()) {
      if (open) take(open);
      else if (!segItems.length && loose.length) { const it = { kind: 'unknown', raw: loose.pop() }; take(it); segItems.push(it); }
    }
    if (!segItems.length && loose.length) segItems.push({ kind: 'unknown', raw: loose.join(' '), rawQty: null, rawUnit: null });
    else ignored.push(...loose);
    raw.push(...segItems);
  }

  const items = [];
  for (const it of raw) {
    if (it.kind === 'unknown') {
      items.push({ status: 'unknown', raw: it.raw, rawQty: it.rawQty, rawUnit: it.rawUnit, qty: it.rawQty, conf: 0 });
      continue;
    }
    const t = it.tag;
    if (t.clarify) {
      items.push({ status: 'clarify', candidates: t.ids, raw: it.raw, rawQty: it.rawQty, rawUnit: it.rawUnit, conf: t.conf });
      continue;
    }
    const p = products.find(x => x.id === t.ids[0]);
    const q = resolveQty(it.rawQty, it.rawUnit, p);
    const conf = round(t.conf * (q.mismatch ? 0.85 : 1), 2);
    const dup = items.find(x => x.status === 'ok' && x.productId === p.id);
    if (dup) { dup.qty = round(dup.qty + q.qty, 3); dup.assumed = dup.assumed && q.assumed; continue; }
    items.push({ status: 'ok', productId: p.id, raw: it.raw, rawQty: it.rawQty, rawUnit: it.rawUnit, qty: q.qty, assumed: !!q.assumed, conf });
  }
  return { items, ignored, source: 'rules' };
}

/** Product ids mentioned anywhere in the text (used for clarify answers and complaints). */
export function findProductIds(text, products) {
  return tag(text, products).filter(t => t.type === 'product').flatMap(t => t.ids);
}

export function hasAny(text, set) {
  return tokens(text).some(t => set.has(t));
}
