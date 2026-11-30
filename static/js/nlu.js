// nlu.js — the swap point for order understanding.
//
// The dialog engine only calls understand(). Today it runs the rule-based parser.
// To use an LLM, implement understandRemote() against /api/understand (see app.py),
// keep the same return shape as parseOrder(), and fall back to the rules on any
// error so ordering keeps working offline.

import { parseOrder } from './parser.js';
import { csrfHeaders } from './api.js';

export const NLU_MODE = 'rules';

export function understand(text, products) {
  return parseOrder(text, products);
}

export async function understandRemote(text, products, lang) {
  try {
    const res = await fetch('/api/v1/understand', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...csrfHeaders() },
      body: JSON.stringify({ text, lang, catalogue: products.map(p => ({ id: p.id, name: p.name, synonyms: p.synonyms, unit: p.unit })) }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.items)) throw new Error('bad shape');
    return { ...data, source: 'llm' };
  } catch {
    return parseOrder(text, products);
  }
}
