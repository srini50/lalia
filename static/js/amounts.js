// amounts.js — money and quantities as spoken words, and back again.
//
//   amountWords(1075, 'tanglish') → "aayirathu ezhupathu anju rooba"
//   amountWords(1075, 'en')       → "one thousand seventy five rupees"
//   amountWords(1075, 'ta')       → "ஆயிரத்து எழுபத்து ஐந்து ரூபாய்"
//   parseAmount("aayirathu ezhupathu anju final") → 1075
//
// Every offer Lalia shows is also read aloud from these words, so the customer and
// the vendor hear exactly the same number.

import { LEX } from './lexicon.js';
import { pname } from './i18n.js';
import { round, fmtNum } from './utils.js';

// ── English (Indian numbering: thousand, lakh, crore) ───────
const EN_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const en99 = n => (n < 20 ? EN_ONES[n] : EN_TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + EN_ONES[n % 10] : ''));
const en999 = n => [Math.floor(n / 100) ? EN_ONES[Math.floor(n / 100)] + ' hundred' : '', n % 100 ? en99(n % 100) : ''].filter(Boolean).join(' ');

export function enWords(n) {
  n = Math.floor(n);
  if (!n) return 'zero';
  const cr = Math.floor(n / 1e7), lk = Math.floor((n % 1e7) / 1e5), th = Math.floor((n % 1e5) / 1000), rest = n % 1000;
  return [cr ? enWords(cr) + ' crore' : '', lk ? en99(lk) + ' lakh' : '', th ? en99(th) + ' thousand' : '', rest ? en999(rest) : '']
    .filter(Boolean).join(' ');
}

// ── Tamil, romanised (Tanglish) ─────────────────────────────
const TG_ONES = ['', 'onnu', 'rendu', 'moonu', 'naalu', 'anju', 'aaru', 'ezhu', 'ettu', 'ombodhu'];
const TG_TEEN = ['pathu', 'pathinonnu', 'pannendu', 'pathimoonu', 'pathinaalu', 'pathinanju', 'pathinaaru', 'pathinezhu', 'pathinettu', 'pathombodhu'];
const TG_TENS = ['', '', 'irupathu', 'muppathu', 'naarpathu', 'aimbathu', 'arubathu', 'ezhupathu', 'enbathu', 'thonnooru'];
const TG_HUND = ['', 'nooru', 'irunooru', 'munnooru', 'naanooru', 'ainooru', 'aranooru', 'ezhunooru', 'ennooru', 'thollaayiram'];
const TG_HUND_C = ['', 'nootri', 'irunootri', 'munnootri', 'naanootri', 'ainootri', 'aranootri', 'ezhunootri', 'ennootri', 'thollaayirathu'];
const TG_THOU = ['', 'aayiram', 'rendaayiram', 'moovaayiram', 'naalaayiram', 'anjaayiram', 'aaraayiram', 'ezhaayiram', 'ettaayiram', 'ombodhaayiram'];

const tg99 = n => {
  if (n < 10) return TG_ONES[n];
  if (n < 20) return TG_TEEN[n - 10];
  if (n === 25) return 'irupathanju';
  return TG_TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + TG_ONES[n % 10] : '');
};
const tg999 = n => {
  const h = Math.floor(n / 100), r = n % 100;
  if (!h) return tg99(r);
  return r ? `${TG_HUND_C[h]} ${tg99(r)}` : TG_HUND[h];
};
// "aayiram" → "aayirathu" when more follows ("aayirathu ezhupathu anju").
const tgJoin = (w, more) => (more ? w.replace(/m$/, 'thu') : w);

export function tgWords(n) {
  n = Math.floor(n);
  if (!n) return 'poojyam';
  const lk = Math.floor(n / 1e5), th = Math.floor((n % 1e5) / 1000), rest = n % 1000;
  const parts = [];
  if (lk) parts.push(tgJoin(`${lk === 1 ? 'oru' : tg99(Math.min(lk, 99))} latcham`, th || rest));
  if (th) parts.push(tgJoin(th < 10 ? TG_THOU[th] : `${tg99(th)} aayiram`, rest));
  if (rest) parts.push(tg999(rest));
  return parts.join(' ');
}

// ── Tamil script ────────────────────────────────────────────
const TA_ONES = ['', 'ஒன்று', 'இரண்டு', 'மூன்று', 'நான்கு', 'ஐந்து', 'ஆறு', 'ஏழு', 'எட்டு', 'ஒன்பது'];
const TA_TEEN = ['பத்து', 'பதினொன்று', 'பன்னிரண்டு', 'பதிமூன்று', 'பதினான்கு', 'பதினைந்து', 'பதினாறு', 'பதினேழு', 'பதினெட்டு', 'பத்தொன்பது'];
const TA_TENS = ['', '', 'இருபது', 'முப்பது', 'நாற்பது', 'ஐம்பது', 'அறுபது', 'எழுபது', 'எண்பது', 'தொண்ணூறு'];
const TA_TENS_C = ['', '', 'இருபத்து', 'முப்பத்து', 'நாற்பத்து', 'ஐம்பத்து', 'அறுபத்து', 'எழுபத்து', 'எண்பத்து', 'தொண்ணூற்று'];
const TA_HUND = ['', 'நூறு', 'இருநூறு', 'முந்நூறு', 'நானூறு', 'ஐநூறு', 'அறுநூறு', 'எழுநூறு', 'எண்ணூறு', 'தொள்ளாயிரம்'];
const TA_HUND_C = ['', 'நூற்று', 'இருநூற்று', 'முந்நூற்று', 'நானூற்று', 'ஐநூற்று', 'அறுநூற்று', 'எழுநூற்று', 'எண்ணூற்று', 'தொள்ளாயிரத்து'];
const TA_THOU = ['', 'ஆயிரம்', 'இரண்டாயிரம்', 'மூவாயிரம்', 'நான்காயிரம்', 'ஐந்தாயிரம்', 'ஆறாயிரம்', 'ஏழாயிரம்', 'எட்டாயிரம்', 'ஒன்பதாயிரம்'];

const ta99 = n => {
  if (n < 10) return TA_ONES[n];
  if (n < 20) return TA_TEEN[n - 10];
  if (n === 25) return 'இருபத்தைந்து';
  const t = Math.floor(n / 10), u = n % 10;
  return u ? `${TA_TENS_C[t]} ${TA_ONES[u]}` : TA_TENS[t];
};
const ta999 = n => {
  const h = Math.floor(n / 100), r = n % 100;
  if (!h) return ta99(r);
  return r ? `${TA_HUND_C[h]} ${ta99(r)}` : TA_HUND[h];
};
const taJoin = (w, more) => (more ? w.replace(/ம்$/, 'த்து') : w);

export function taWords(n) {
  n = Math.floor(n);
  if (!n) return 'பூஜ்யம்';
  const lk = Math.floor(n / 1e5), th = Math.floor((n % 1e5) / 1000), rest = n % 1000;
  const parts = [];
  if (lk) parts.push(taJoin(`${lk === 1 ? 'ஒரு' : ta99(Math.min(lk, 99))} லட்சம்`, th || rest));
  if (th) parts.push(taJoin(th < 10 ? TA_THOU[th] : `${ta99(th)} ஆயிரம்`, rest));
  if (rest) parts.push(ta999(rest));
  return parts.join(' ');
}

const WORDS = { en: enWords, tanglish: tgWords, ta: taWords };
export const numberWords = (n, lang) => (WORDS[lang] || enWords)(n);

/** Rupees (and paise, if any) as words in the given language. */
export function amountWords(amount, lang = 'en') {
  const v = round(Math.abs(Number(amount) || 0), 2);
  const r = Math.floor(v);
  const p = Math.round((v - r) * 100);
  if (lang === 'ta') {
    const rs = r ? `${r === 1 ? 'ஒரு' : taWords(r)} ரூபாய்` : '';
    return [rs, p ? `${taWords(p)} பைசா` : ''].filter(Boolean).join(' ') || 'பூஜ்யம் ரூபாய்';
  }
  if (lang === 'tanglish') {
    const rs = r ? `${r === 1 ? 'oru' : tgWords(r)} rooba` : '';
    return [rs, p ? `${tgWords(p)} paisa` : ''].filter(Boolean).join(' ') || 'poojyam rooba';
  }
  const rs = r ? `${enWords(r)} ${r === 1 ? 'rupee' : 'rupees'}` : '';
  return [rs, p ? `${enWords(p)} paise` : ''].filter(Boolean).join(' and ') || 'zero rupees';
}

// ── Quantities ──────────────────────────────────────────────
const UNIT_WORD = {
  en: { kg: 'kilo', L: 'litre', packet: 'packet', dozen: 'dozen', bunch: 'bunch', nos: '' },
  tanglish: { kg: 'kilo', L: 'litre', packet: 'packet', dozen: 'dozen', bunch: 'kattu', nos: '' },
  ta: { kg: 'கிலோ', L: 'லிட்டர்', packet: 'பாக்கெட்', dozen: 'டஜன்', bunch: 'கட்டு', nos: '' },
};
const FRACTION_WORD = {
  tanglish: { 0.25: 'kaal', 0.5: 'arai', 0.75: 'mukkal' },
  ta: { 0.25: 'கால்', 0.5: 'அரை', 0.75: 'முக்கால்' },
};

/** "25 kg" → "irupathanju kilo" / "25 kilo" / "இருபத்தைந்து கிலோ". */
export function qtyWords(qty, unit, lang = 'en') {
  const u = (UNIT_WORD[lang] || UNIT_WORD.en)[unit] ?? unit;
  if ((unit === 'kg' || unit === 'L') && qty < 1 && !FRACTION_WORD.ta[round(qty, 2)]) {
    const small = round(qty * 1000, 0);
    const su = unit === 'kg' ? { en: 'grams', tanglish: 'gram', ta: 'கிராம்' } : { en: 'ml', tanglish: 'ml', ta: 'மில்லி' };
    return lang === 'en' ? `${small} ${su.en}` : `${numberWords(small, lang)} ${su[lang]}`;
  }
  if (lang === 'en') {
    const plural = qty !== 1 && (unit === 'packet' || unit === 'bunch') ? (unit === 'bunch' ? 'es' : 's') : '';
    return `${fmtNum(qty)} ${u}${plural}`.trim();
  }
  const whole = Math.floor(qty);
  const frac = round(qty - whole, 2);
  const fw = FRACTION_WORD[lang]?.[frac] || '';
  const one = lang === 'ta' ? 'ஒரு' : 'oru';
  const ww = whole ? (whole === 1 && !fw ? one : numberWords(whole, lang)) : '';
  return [ww, fw, u].filter(Boolean).join(' ');
}

const COUNT_NOUN = { en: n => `${n} items`, tanglish: n => `${tgWords(n)} porul`, ta: n => `${taWords(n)} பொருட்கள்` };
const TOTAL_WORD = { en: 'Total', tanglish: 'Mothham', ta: 'மொத்தம்' };
const PER_UNIT = {
  en: (u, a) => `${a} per ${u}`,
  tanglish: (u, a) => `${u}-ku ${a}`,
  ta: (u, a) => `${u}க்கு ${a}`,
};

const capFirst = s => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The sentence Lalia speaks for an amount:
 *   "Irupathanju kilo arisi, aayirathu ezhupathu anju rooba"
 *   "25 kilo rice, one thousand seventy five rupees"
 * items: [{productId, qty, unit}] (optional), rate: per-unit price to mention (suppliers).
 */
export function amountSpeech(lang, { amount, items = null, products = [], label = null, rate = null } = {}) {
  const L = WORDS[lang] ? lang : 'en';
  const parts = [];
  if (label === 'total') parts.push(TOTAL_WORD[L]);
  if (items && items.length === 1) {
    const it = items[0];
    const p = products.find(x => x.id === it.productId);
    const name = p ? pname(p, L).toLowerCase() : '';
    parts.push(`${qtyWords(it.qty, it.unit, L)} ${L === 'ta' ? pname(p, 'ta') : name}`.trim());
    if (rate != null) parts.push(PER_UNIT[L]((UNIT_WORD[L] || UNIT_WORD.en)[it.unit] || it.unit, amountWords(rate, L)));
  } else if (items && items.length > 1) {
    parts.push(COUNT_NOUN[L](items.length));
  }
  parts.push(rate != null ? `${TOTAL_WORD[L].toLowerCase()} ${amountWords(amount, L)}` : amountWords(amount, L));
  return capFirst(parts.join(', '));
}

// ── Speech → amount ─────────────────────────────────────────
// Word table: value words add up, "hundred" multiplies, "thousand"/"aayiram"/"lakh" scale.
const VALUE = new Map();
const SCALE = new Map([['thousand', 1000], ['aayiram', 1000], ['aayirathu', 1000], ['ayiram', 1000], ['ayirathu', 1000],
  ['ஆயிரம்', 1000], ['ஆயிரத்து', 1000], ['lakh', 1e5], ['lakhs', 1e5], ['lac', 1e5], ['latcham', 1e5], ['latchathu', 1e5],
  ['laksham', 1e5], ['லட்சம்', 1e5], ['லட்சத்து', 1e5], ['crore', 1e7], ['kodi', 1e7]]);
const MULTIPLY = new Map([['hundred', 100]]);

for (const [w, v] of LEX.NUMBERS) if (w !== 'a' && w !== 'an') VALUE.set(w, v);
for (const [w, v] of LEX.FRACTIONS) VALUE.set(w, v);
EN_ONES.forEach((w, i) => i && VALUE.set(w, i));
EN_TENS.forEach((w, i) => w && VALUE.set(w, i * 10));
TG_ONES.forEach((w, i) => w && VALUE.set(w, i));
TG_TEEN.forEach((w, i) => VALUE.set(w, 10 + i));
TA_ONES.forEach((w, i) => w && VALUE.set(w, i));
TA_TEEN.forEach((w, i) => VALUE.set(w, 10 + i));
[TG_TENS, TA_TENS, TA_TENS_C].forEach(list => list.forEach((w, i) => w && VALUE.set(w, i * 10)));
[TG_HUND, TG_HUND_C, TA_HUND, TA_HUND_C].forEach(list => list.forEach((w, i) => w && VALUE.set(w, i * 100)));
[['nootru', 100], ['nutri', 100], ['nooththi', 100], ['oru', 1], ['ஒரு', 1], ['இருபத்தைந்து', 25]].forEach(([w, v]) => VALUE.set(w, v));
TG_THOU.forEach((w, i) => { if (i > 1) { VALUE.set(w, i * 1000); VALUE.set(w.replace(/m$/, 'thu'), i * 1000); } });
TA_THOU.forEach((w, i) => { if (i > 1) { VALUE.set(w, i * 1000); VALUE.set(w.replace(/ம்$/, 'த்து'), i * 1000); } });
// Spoken glued forms: "irupathaaru" (26), "irupathanju" (25), "ezhupathettu" (78)…
TG_TENS.forEach((w, t) => {
  if (!w) return;
  const stem = w.replace(/u$/, '');
  TG_ONES.forEach((u, i) => { if (u) { VALUE.set(stem + u, t * 10 + i); VALUE.set(stem + 'i' + u, t * 10 + i); } });
});

const RUPEE = new Set(['rupee', 'rupees', 'rs', 'rooba', 'roopa', 'rupa', 'ruba', 'rubai', 'roobai', 'rupai', 'ரூபாய்', 'ரூபா', 'ரூ', 'inr']);
const PAISE = new Set(['paisa', 'paise', 'paisas', 'பைசா']);
const JOINERS = new Set(['and', 'um', 'matrum', 'மற்றும்']);
const SUFFIXES = ['ukku', 'kku', 'ku', 'க்கு', 'ுக்கு', 'ah', 'aa', 'a'];

function lookup(tok) {
  if (VALUE.has(tok) || SCALE.has(tok) || MULTIPLY.has(tok) || RUPEE.has(tok) || PAISE.has(tok)) return tok;
  for (const suf of SUFFIXES) {
    if (tok.length > suf.length + 1 && tok.endsWith(suf)) {
      const base = tok.slice(0, -suf.length);
      if (VALUE.has(base) || SCALE.has(base) || RUPEE.has(base) || /^\d+(\.\d+)?$/.test(base)) return base;
    }
  }
  return tok;
}

/**
 * Pull a rupee amount out of a sentence. Numbers in front of a unit word
 * ("25 kilo") are quantities and are skipped; if several amounts are said,
 * the last one wins ("1100 illa, 1075"). Returns null when no amount is heard.
 */
export function parseAmount(text) {
  const clean = String(text || '').toLowerCase()
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/₹\s*/g, ' rs ')
    .replace(/\/-/g, ' ')
    .replace(/rs\.?(?=\d)/g, 'rs ');
  const toks = clean.split(/[^\p{L}\p{M}\d.]+/u).filter(Boolean).map(t => t.replace(/^\.+|\.+$/g, '')).filter(Boolean);
  const groups = [];
  let total = 0, cur = 0, seen = false;
  const close = tag => {
    if (seen) groups.push({ value: round(total + cur, 2), tag });
    total = 0; cur = 0; seen = false;
  };
  for (const raw of toks) {
    const tok = lookup(raw);
    if (/^\d+(\.\d+)?$/.test(tok)) {
      // "2 thousand 500" continues a number; "1100 … 1075" starts a new one.
      if (seen && !(total > 0 && cur === 0)) close(null);
      cur += Number(tok);
      seen = true;
      continue;
    }
    if (RUPEE.has(tok)) { close('rupee'); continue; }
    if (PAISE.has(tok)) { close('paise'); continue; }
    if (LEX.UNITS.has(tok)) { total = 0; cur = 0; seen = false; continue; }   // "25 kilo" is a quantity
    if (MULTIPLY.has(tok)) { cur = (cur || 1) * MULTIPLY.get(tok); seen = true; continue; }
    if (SCALE.has(tok)) { total += (cur || 1) * SCALE.get(tok); cur = 0; seen = true; continue; }
    if (VALUE.has(tok)) { cur += VALUE.get(tok); seen = true; continue; }
    if (JOINERS.has(tok) && seen) continue;
    close(null);
  }
  close(null);
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (g.tag === 'paise') {
      const prev = groups[i - 1];
      if (prev && prev.tag === 'rupee') return round(prev.value + g.value / 100, 2);
      continue;
    }
    if (g.value > 0) return g.value;
  }
  return null;
}
