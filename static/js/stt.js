// stt.js — server speech-to-text (Wispr Flow → Whisper) and translation (gpt-4o-mini).
//
// The browser records with MediaRecorder; we convert to 16 kHz mono PCM16 WAV (what
// the Wispr Flow API expects; Whisper accepts it too) and POST /api/transcribe with
// vocabulary hints from the live catalogue and vendor list. Browser speech
// recognition keeps running alongside, so there is always a fallback transcript.
//
// Items and numbers are parsed from the ORIGINAL transcript. Translation is shown
// for meaning and used for free-text replies; a translation that drops a number is
// not used.

import * as store from './store.js';
import { csrfHeaders } from './api.js';

export const status = { ready: false, providers: [], languages: [], translate: null };
const listeners = new Set();
export const onStatus = fn => { listeners.add(fn); if (status.ready) fn(status); };

export const loaded = fetch('/api/v1/health')
  .then(r => (r.ok ? r.json() : {}))
  .catch(() => ({}))
  .then(h => {
    Object.assign(status, { ready: true, providers: h.stt || [], languages: h.stt_languages || [], translate: h.translate || null });
    listeners.forEach(fn => fn(status));
    return status;
  });

export const serverSTT = () => status.providers.length > 0 && !!window.MediaRecorder && !!navigator.mediaDevices?.getUserMedia;

const NAMES = { wispr: 'Wispr Flow', whisper: 'Whisper', browser: 'browser', none: '' };
export const providerName = p => NAMES[p] ?? p ?? '';

// Market words the models should spell the way the shop says them.
const SLANG = ['moota', 'petti', 'kilo', 'litre', 'packet', 'kaal', 'arai', 'mukkal', 'seri', 'venam', 'dhaan', 'podhum',
  'kammi', 'kadan', 'rate', 'enna', 'naalaikku', 'kaalaila', 'vandhuchu', 'azhugi', 'anuppuren', 'innum', 'illa',
  'irupathettu', 'aimbathu', 'aayiram', 'rooba', 'Vel Mart', 'Lalia'];

/** Vocabulary hints: local item names, vendor and customer names, slang. */
export function hints(limit = 160) {
  const s = store.get();
  const out = new Set();
  for (const p of s.products) { out.add(p.synonyms[0]); if (p.synonyms[1]) out.add(p.synonyms[1]); }
  for (const v of s.suppliers) out.add(v.name);
  for (const c of s.customers) out.add(c.name);
  SLANG.forEach(w => out.add(w));
  return [...out].filter(Boolean).slice(0, limit);
}

// ── Audio → 16 kHz mono PCM16 WAV ───────────────────────────
export function encodeWav(samples, rate = 16000) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return buf;
}

/** Mix channels to mono and resample (box filter down, linear up). */
export function toMono16k(channels, fromRate, toRate = 16000) {
  const n = channels[0].length;
  const mono = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) mono[i] += ch[i] / channels.length;
  if (fromRate === toRate) return mono;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(n / ratio));
  for (let i = 0; i < out.length; i++) {
    if (ratio > 1) {
      const a = Math.floor(i * ratio), b = Math.min(n, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = a; j < b; j++) sum += mono[j];
      out[i] = sum / Math.max(1, b - a);
    } else {
      const x = i * ratio, j = Math.floor(x), f = x - j;
      out[i] = mono[j] * (1 - f) + (mono[j + 1] ?? mono[j]) * f;
    }
  }
  return out;
}

export async function toWav16k(blob) {
  // Decoding with a 16 kHz offline context resamples while decoding: no audio device
  // needed, never "suspended", no rendering pass.
  const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await blob.arrayBuffer());
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
  return encodeWav(toMono16k(channels, decoded.sampleRate, 16000), 16000);
}

export function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Transcribe a recording on the server.
 * Resolves to {text, provider, confidence, unclear:[segment text], detected_language} or throws.
 */
export async function transcribe(blob, extraHints = []) {
  const wav = await toWav16k(blob);
  const r = await fetch('/api/v1/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...csrfHeaders() },
    body: JSON.stringify({ audio: toBase64(wav), hints: [...extraHints, ...hints()].slice(0, 200), languages: status.languages }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.text) throw new Error(j.error?.message || j.error || `transcribe ${r.status}`);
  return {
    text: j.text,
    provider: j.provider,
    confidence: j.confidence ?? null,
    unclear: (j.segments || []).filter(s => s.low && s.no_speech <= 0.6 && s.text).map(s => s.text),
    detected_language: j.detected_language,
  };
}

// ── Translation ─────────────────────────────────────────────
const cache = new Map();
const TAMIL_HINT = /[஀-௿]|\b(venum|venam|kilo|seri|thakkali|paal|arisi|vengayam|urulai|muttai|rendu|oru|anju|pathu|kammi|kadan|dhaan|illa|vandhuchu|rate enna|naalaikku|pannunga|kudunga|irukku)\b/i;
export const looksTamil = text => TAMIL_HINT.test(String(text || ''));

/** Translate free text. Resolves to the translation, or null when off, failed or a number was lost. */
export async function translate(text, to = 'en') {
  text = String(text || '').trim();
  if (!text || !status.translate) return null;
  const key = `${to}|${text}`;
  if (cache.has(key)) return cache.get(key);
  const p = fetch('/api/v1/translate', { method: 'POST', headers: { 'Content-Type': 'application/json', ...csrfHeaders() }, body: JSON.stringify({ text, to }) })
    .then(r => (r.ok ? r.json() : null))
    .then(j => (j && j.numbers_ok && j.text && j.text.toLowerCase() !== text.toLowerCase() ? j.text : null))
    .catch(() => null);
  cache.set(key, p);
  return p;
}

/** Add an English line under a transcript once the translation arrives. */
export function attachEnglish(text, locate) {
  if (!status.translate || !looksTamil(text)) return;
  translate(text, 'en').then(en => {
    if (!en) return;
    store.update(() => { const target = locate(); if (target) target.en = en; });
  });
}
