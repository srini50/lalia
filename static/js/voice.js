// voice.js — speech recognition (hold-to-talk) and speech synthesis.
//
// Uses the browser's Web Speech API. A telephony/IVR or WhatsApp voice-note
// integration would replace listen() with server-side speech-to-text and keep the
// same {onInterim, onFinal} callbacks.

import { isTamilScript } from './utils.js';
import * as stt from './stt.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
/** True when some speech-to-text is available: server (Wispr/Whisper) or the browser's own. */
export let canListen = !!SR;
stt.onStatus(() => { canListen = !!SR || stt.serverSTT(); });
export const canSpeak = 'speechSynthesis' in window;

let voices = [];
function loadVoices() { voices = canSpeak ? speechSynthesis.getVoices() : []; }
if (canSpeak) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }

function pickVoice(tag) {
  const norm = v => v.lang.replace('_', '-').toLowerCase();
  const t = tag.toLowerCase();
  return voices.find(v => norm(v) === t) || voices.find(v => norm(v).startsWith(t.split('-')[0] + '-')) || null;
}
export const hasTamilVoice = () => !!pickVoice('ta-IN');

/** Turn display text into something a TTS voice reads naturally. */
function speakify(text, tamil) {
  return String(text)
    .replace(/[\u{1F300}-\u{1FAFF}☀-➿]/gu, '')
    .replace(/₹\s?([\d,]+(?:\.\d+)?)/g, (_, n) => `${n.replace(/,/g, '')} ${tamil ? 'ரூபாய்' : 'rupees'}`)
    .replace(/(\d)\s?kg\b/g, `$1 ${tamil ? 'கிலோ' : 'kilo'}`)
    .replace(/(\d)\s?g\b/g, `$1 ${tamil ? 'கிராம்' : 'grams'}`)
    .replace(/(\d)\s?ml\b/g, `$1 ml`)
    .replace(/(\d)\s?L\b/g, `$1 ${tamil ? 'லிட்டர்' : 'litre'}`)
    .replace(/\bnos\b/g, '')
    .replace(/½/g, tamil ? 'அரை' : 'half').replace(/¼/g, tamil ? 'கால்' : 'quarter').replace(/¾/g, tamil ? 'முக்கால்' : 'three quarter')
    .replace(/(\d)%/g, `$1 ${tamil ? 'சதவீதம்' : 'percent'}`)
    .replace(/−/g, 'minus ')
    .replace(/[“”"]/g, '');
}

let muted = false;
export const setMuted = m => { muted = !!m; if (muted) stopSpeaking(); };

const listeners = new Set();
export const onSpeakingChange = fn => listeners.add(fn);
let speakingCount = 0;
function setSpeaking(delta) {
  speakingCount = Math.max(0, speakingCount + delta);
  listeners.forEach(fn => fn(speakingCount > 0));
}

/**
 * Speak a reply. lang: 'ta' | 'tanglish' | 'en'. If the device has no Tamil voice,
 * the Tanglish version (alt) is read with an Indian-English voice instead.
 */
export function speak(text, { lang = 'en', alt = null, pitch = 1, rate = 0.92 } = {}) {
  if (muted || !canSpeak || !text) return;
  let sayText = text;
  let tag = lang === 'ta' ? 'ta-IN' : 'en-IN';
  if (lang === 'ta' && !hasTamilVoice()) {
    if (alt) { sayText = alt; tag = 'en-IN'; }
  }
  const tamil = tag === 'ta-IN';
  const u = new SpeechSynthesisUtterance(speakify(sayText, tamil));
  u.lang = tag;
  const v = pickVoice(tag) || (tamil ? null : pickVoice('en-GB') || pickVoice('en-US'));
  if (v) u.voice = v;
  u.rate = rate;
  u.pitch = pitch;
  u.onstart = () => setSpeaking(1);
  u.onend = u.onerror = () => setSpeaking(-1);
  speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if (canSpeak) speechSynthesis.cancel();
  speakingCount = 0;
  listeners.forEach(fn => fn(false));
}

/** Friendly text for mic errors. */
export function micError(err) {
  return {
    'stt-fallback': 'Speech service unavailable, so the browser transcript was used.',
    'stt-failed': "Couldn't transcribe that. Please try again or type it.",
    'not-allowed': 'Microphone permission was denied. Allow it in the address bar, or type instead.',
    'service-not-allowed': 'Microphone permission was denied. Allow it in the address bar, or type instead.',
    network: 'Speech service unreachable (needs internet). Type, or use the demo buttons.',
    'audio-capture': 'No microphone found.',
    fallback: 'Tamil speech recognition unavailable here, using English (India).',
    unsupported: 'Voice input needs Chrome or Edge, or a speech API key on the server.',
  }[err] || 'Mic: ' + err;
}

/** Replay a customer's voice note: recorded audio if we have it, otherwise read the transcript. */
const recordings = new Map();
export const attachRecording = (msgId, url) => recordings.set(msgId, url);
export function replay(msgId, transcript) {
  const url = recordings.get(msgId);
  if (url) { new Audio(url).play().catch(() => {}); return; }
  speak(transcript, { lang: isTamilScript(transcript) ? 'ta' : 'en', rate: 1 });
}

/**
 * Start listening. Returns a controller with stop(). Calls onFinal(transcript, meta) once.
 *
 * With a server provider configured (Wispr Flow → Whisper), the recording is sent to
 * /api/transcribe and that transcript wins; the browser's own recognition runs alongside
 * for live text and as the fallback. meta: {duration, audioUrl, lang, provider,
 * confidence, unclear:[low-confidence parts], browserText}.
 * Browser recognition falls back from ta-IN to en-IN if Tamil isn't supported.
 */
export function listen({ lang = 'ta-IN', onInterim, onFinal, onError, record = true, hints = [] } = {}) {
  const server = stt.serverSTT();
  if (!SR && !server) { onError?.('unsupported'); return { stop() {} }; }
  record = record || server;
  let finalText = '';
  let interim = '';
  let stopped = false;
  let finished = false;
  let rec = null;
  let recorder = null;
  let chunks = [];
  let stream = null;
  const started = Date.now();
  let currentLang = lang;

  const finish = () => {
    if (finished) return;
    finished = true;
    const browserText = (finalText || interim).trim();
    const duration = Math.max(1, Math.round((Date.now() - started) / 1000));
    const done = async blob => {
      const audioUrl = blob ? URL.createObjectURL(blob) : null;
      const base = { duration, audioUrl, lang: currentLang, browserText };
      if (server && blob && blob.size > 2000) {
        onInterim?.(browserText ? `${browserText} …` : '…');
        try {
          const r = await stt.transcribe(blob, hints);
          onFinal?.(r.text, { ...base, provider: r.provider, confidence: r.confidence, unclear: r.unclear, detected: r.detected_language });
          return;
        } catch (e) {
          onError?.(browserText ? 'stt-fallback' : 'stt-failed');
        }
      }
      onFinal?.(browserText, { ...base, provider: SR ? 'browser' : 'none' });
    };
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = () => {
        stream?.getTracks().forEach(t => t.stop());
        done(chunks.length ? new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }) : null);
      };
      recorder.stop();
    } else {
      stream?.getTracks().forEach(t => t.stop());
      done(null);
    }
  };

  const start = tag => {
    currentLang = tag;
    rec = new SR();
    rec.lang = tag;
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    rec.onresult = e => {
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += ' ' + r[0].transcript;
        else interim += r[0].transcript;
      }
      onInterim?.((finalText + ' ' + interim).trim());
    };
    rec.onerror = e => {
      if (e.error === 'language-not-supported' && tag !== 'en-IN') { rec.onend = null; start('en-IN'); onError?.('fallback'); return; }
      if (['not-allowed', 'service-not-allowed', 'audio-capture', 'network'].includes(e.error)) stopped = true;
      if (e.error !== 'no-speech' && e.error !== 'aborted') onError?.(e.error);
    };
    rec.onend = () => {
      if (!stopped) { try { rec.start(); return; } catch { /* fall through */ } }
      finish();
    };
    try { rec.start(); } catch (err) { onError?.(String(err)); }
  };

  if (record && navigator.mediaDevices?.getUserMedia && window.MediaRecorder) {
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }).then(s => {
      stream = s;
      if (stopped) { s.getTracks().forEach(t => t.stop()); return; }
      recorder = new MediaRecorder(s);
      recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
      recorder.start();
    }).catch(err => {
      if (!SR) { stopped = true; onError?.(err?.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture'); finish(); }
    });
  }
  if (SR) start(lang);
  else onInterim?.('…');

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (!rec) { finish(); return; }
      try { rec.stop(); } catch { finish(); }
    },
  };
}
