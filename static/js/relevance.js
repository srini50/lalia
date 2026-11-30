// relevance.js — is the customer asking for something a grocery shop sells?
//
// Runs on the parser's output, before anything reaches the order. Three outcomes:
//   • items Vel Mart can never sell (phones, clothes, medicines, petrol, tickets,
//     restaurant food, alcohol/tobacco…) are taken out and Lalia says why;
//   • a message that is not an order at all (weather, cricket, movies…) gets
//     "I can only help with Vel Mart orders";
//   • anything else unknown stays an "unknown item" (it may be a grocery item that
//     is not in the catalogue yet, e.g. "maggi"), so the shop can still be asked.
// Grocery words ("masala", "podi", "maavu", "oil"…) always win, so "biryani masala"
// or "dosa maavu" are never refused.

import { tokens } from './parser.js';

export const NOT_SOLD = {
  electronics: ['phone', 'phones', 'mobile', 'iphone', 'smartphone', 'cellphone', 'cell phone', 'laptop', 'computer', 'tv', 'television',
    'fridge', 'refrigerator', 'washing machine', 'charger', 'earphone', 'earphones', 'headphone', 'headphones', 'earbuds', 'smartwatch',
    'camera', 'air conditioner', 'போன்', 'மொபைல்', 'டிவி'],
  medicine: ['medicine', 'medicines', 'tablet', 'tablets', 'maathirai', 'mathirai', 'marundhu', 'marunthu', 'paracetamol', 'dolo', 'crocin',
    'syrup', 'cough syrup', 'injection', 'ointment', 'மருந்து', 'மாத்திரை'],
  fuel: ['petrol', 'diesel', 'kerosene', 'gas cylinder', 'cylinder', 'lpg', 'பெட்ரோல்', 'டீசல்', 'சிலிண்டர்'],
  clothing: ['shirt', 'shirts', 'tshirt', 't shirt', 'pant', 'pants', 'jeans', 'saree', 'sari', 'dress', 'churidar', 'nighty', 'veshti',
    'dhoti', 'lungi', 'kurta', 'சேலை', 'சட்டை'],
  footwear: ['shoe', 'shoes', 'chappal', 'chappals', 'slipper', 'slippers', 'sandal', 'sandals', 'seruppu', 'cheruppu', 'செருப்பு'],
  jewellery: ['jewel', 'jewels', 'jewellery', 'jewelry', 'nagai', 'necklace', 'earring', 'earrings', 'bangle', 'bangles', 'valayal', 'நகை'],
  vehicles: ['bike', 'scooter', 'motorcycle', 'car', 'bicycle', 'பைக்'],
  furniture: ['sofa', 'chair', 'cot', 'mattress', 'almirah', 'furniture', 'நாற்காலி'],
  travel: ['ticket', 'tickets', 'bus ticket', 'train ticket', 'flight', 'cab', 'taxi', 'uber', 'ola', 'rapido', 'டிக்கெட்'],
  restaurant: ['biryani', 'briyani', 'pizza', 'burger', 'shawarma', 'parotta', 'porotta', 'fried rice', 'kfc', 'பிரியாணி', 'பரோட்டா'],
  restricted: ['beer', 'brandy', 'whisky', 'whiskey', 'rum', 'vodka', 'wine', 'liquor', 'alcohol', 'sarakku', 'saraayam', 'tasmac',
    'cigarette', 'cigarettes', 'cigar', 'beedi', 'bidi', 'gutka', 'tobacco', 'pugaiyilai', 'மது', 'சாராயம்', 'சிகரெட்', 'பீடி'],
  services: ['recharge', 'haircut', 'plumber', 'electrician', 'mechanic', 'loan', 'insurance', 'doctor', 'appointment', 'room booking', 'hotel room'],
};

// Not an order at all.
const OFF_TOPIC = ['weather', 'climate', 'mazhai', 'rain', 'cricket', 'score', 'joke', 'jokes', 'song', 'songs', 'paattu', 'movie', 'movies',
  'cinema', 'padam', 'news', 'politics', 'election', 'homework', 'மழை', 'கிரிக்கெட்', 'பாட்டு', 'சினிமா', 'செய்தி'];

// A grocery word in the phrase means it is a grocery item, whatever else it says.
const GROCERY_HINTS = new Set(['masala', 'powder', 'podi', 'thool', 'maavu', 'mavu', 'mix', 'flour', 'oil', 'ennai', 'rice', 'arisi', 'batter',
  'essence', 'sauce', 'paste', 'pickle', 'oorugai', 'urugai', 'dal', 'paruppu', 'seeds', 'leaves', 'keerai', 'juice', 'biscuit', 'biscuits',
  'மசாலா', 'பொடி', 'தூள்', 'மாவு', 'எண்ணெய்', 'அரிசி', 'பருப்பு']);

const pad = raw => ` ${tokens(raw).join(' ')} `;

/** The non-grocery category a phrase belongs to, with the word that matched; null when it may be grocery. */
export function notSold(raw) {
  const toks = tokens(raw);
  if (!toks.length || toks.some(t => GROCERY_HINTS.has(t))) return null;
  const s = ` ${toks.join(' ')} `;
  for (const [category, terms] of Object.entries(NOT_SOLD)) {
    const term = terms.find(t => s.includes(` ${t} `));
    if (term) return { category, term };
  }
  return null;
}

export const isOffTopic = text => OFF_TOPIC.some(t => pad(text).includes(` ${t} `));

/**
 * Check a parsed order.
 * Returns { items, blocked: [{raw, term, category}], offTopic }:
 *   items     the parser's items with refused and non-order lines removed
 *   blocked   things Vel Mart does not sell (say so, never "ask the shop")
 *   offTopic  true when the message is not an order at all
 */
export function checkRelevance(text, parsed) {
  const items = [];
  const blocked = [];
  let chatter = false;
  for (const it of parsed.items) {
    // A fuzzy product match on a non-grocery word is a mishearing: "mazhai" (rain) is not "malli".
    const fuzzy = it.status !== 'unknown' && !(it.conf >= 1);
    const hit = it.status === 'unknown' || fuzzy ? notSold(it.raw) : null;
    if (hit) blocked.push({ raw: it.raw, ...hit });
    else if (fuzzy && isOffTopic(it.raw)) chatter = true;
    else items.push(it);
  }
  // Words the parser set aside next to real items ("thakkali venum, phone um venum").
  for (const w of parsed.ignored || []) {
    const hit = notSold(w);
    if (hit && !blocked.some(b => b.term === hit.term)) blocked.push({ raw: w, ...hit });
  }

  const grocery = items.filter(i => i.status !== 'unknown');
  // A long "unknown item" with no quantity is a sentence, not an order line.
  const sentence = i => i.status === 'unknown' && i.rawQty == null && tokens(i.raw).length > 5;
  const offTopic = !grocery.length && !blocked.length && (chatter || isOffTopic(text) || (items.length > 0 && items.every(sentence)));
  return { items: offTopic ? [] : items.filter(i => !(grocery.length && sentence(i))), blocked, offTopic };
}
