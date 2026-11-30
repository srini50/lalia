// catalogue.js — seed products, demo customers and 60 days of order history.
//
// Every product carries its local names (synonyms) so the parser can map
// "thakkali" / "takkali" / "tomato" → Tomato. Shopkeepers edit all of this from
// the dashboard's Catalogue tab; the seed is only the starting point.

import { DAY, round, startOfToday } from './utils.js';

const STEP = { kg: 0.25, L: 0.5, nos: 1, packet: 1, dozen: 0.5, bunch: 1 };
const LOW = { kg: 10, L: 8, nos: 30, packet: 8, dozen: 4, bunch: 8 };

function P(id, name, ta, synonyms, category, price, unit, stock, x = {}) {
  return {
    id, name, ta, synonyms, category, price, unit, stock,
    lowAt: x.lowAt ?? LOW[unit] ?? 5,
    defaultQty: x.defaultQty ?? 1,
    step: x.step ?? STEP[unit] ?? 1,
    packSize: x.packSize ?? null,      // e.g. curd packet = 500 g
    packUnit: x.packUnit ?? null,
    sackQty: x.sackQty ?? null,              // "oru moota" in this product's unit (vendor orders)
    boxQty: x.boxQty ?? null,                // "oru petti"
    discountRules: x.discountRules ?? [],   // [{minQty, pct}]
    maxDiscount: x.maxDiscount ?? 0,         // most the shop will negotiate to
    minPrice: x.minPrice ?? null,            // lowest price per unit (blank = price × (1 − max %))
    autoPct: x.autoPct ?? null,              // Lalia may offer up to this % herself (blank = best bulk rule)
    cost: x.cost ?? Math.round(price * 0.8 * 2) / 2,   // purchase price from suppliers
    incoming: 0, incomingDate: null,         // stock agreed with a supplier, not yet received
    substitutes: x.substitutes ?? [],
  };
}

export const SEED_PRODUCTS = [
  P('tomato', 'Tomato', 'தக்காளி', ['thakkali', 'takkali', 'thakali', 'thakkaali', 'takali', 'tamato', 'tomoto', 'tomatto', 'tomato', 'tomatoes', 'tomatos'], 'Vegetables', 40, 'kg', 60, { boxQty: 15 }),
  P('onion', 'Onion', 'வெங்காயம்', ['vengayam', 'vengaayam', 'venkayam', 'vengayum', 'bellari', 'onion', 'onions'], 'Vegetables', 35, 'kg', 90, { discountRules: [{ minQty: 10, pct: 2 }], maxDiscount: 4, sackQty: 10 }),
  P('potato', 'Potato', 'உருளைக்கிழங்கு', ['urulaikizhangu', 'urulai kizhangu', 'urulaikilangu', 'urulakizhangu', 'uruzhaikizhangu', 'urulai', 'potato', 'potatoes', 'aloo'], 'Vegetables', 30, 'kg', 70, { sackQty: 10 }),
  P('ginger', 'Ginger', 'இஞ்சி', ['inji', 'inchi', 'injee', 'ginger'], 'Vegetables', 160, 'kg', 6, { lowAt: 3, defaultQty: 0.25, sackQty: 10 }),
  P('carrot', 'Carrot', 'கேரட்', ['carrot', 'carrots', 'kerat', 'karat'], 'Vegetables', 60, 'kg', 25),
  P('brinjal', 'Brinjal', 'கத்தரிக்காய்', ['kathirikai', 'kathrikai', 'kathirikkai', 'kathrikka', 'brinjal', 'eggplant'], 'Vegetables', 40, 'kg', 20),
  P('greenchilli', 'Green Chilli', 'பச்சை மிளகாய்', ['pachai milagai', 'pachamilagai', 'pacha milagai', 'milagai', 'green chilli', 'green chili'], 'Vegetables', 80, 'kg', 8, { defaultQty: 0.1, step: 0.1, lowAt: 2 }),
  P('coriander', 'Coriander Leaves', 'கொத்தமல்லி', ['kothamalli', 'kothamali', 'kothumalli', 'malli', 'coriander'], 'Vegetables', 10, 'bunch', 40),
  P('spinach', 'Spinach (Palak)', 'பாலக் கீரை', ['paalak', 'palak', 'paalak keerai', 'palak keerai', 'spinach', 'keerai'], 'Vegetables', 20, 'bunch', 30),
  P('coconut', 'Coconut', 'தேங்காய்', ['thengai', 'thengaai', 'thenga', 'tengai', 'coconut'], 'Vegetables', 35, 'nos', 60, { lowAt: 15 }),
  P('banana', 'Banana', 'வாழைப்பழம்', ['vazhaipazham', 'valaipazham', 'vazhapazham', 'pazham', 'banana', 'bananas'], 'Fruits', 60, 'dozen', 20),

  P('milk', 'Milk (Toned)', 'பால்', ['paal', 'pal', 'paalu', 'milk'], 'Dairy', 60, 'L', 40, { packSize: 0.5, packUnit: 'L', lowAt: 10, substitutes: ['arokya-milk'] }),
  P('aavin-milk', 'Aavin Milk', 'ஆவின் பால்', ['aavin', 'avin', 'aavin paal', 'avin paal', 'aavin milk', 'ஆவின்'], 'Dairy', 58, 'packet', 0, { packSize: 1, packUnit: 'L', substitutes: ['arokya-milk'] }),
  P('arokya-milk', 'Arokya Milk', 'ஆரோக்யா பால்', ['arokya', 'arogya', 'aarokya', 'arokya paal', 'arogya paal', 'arokya milk'], 'Dairy', 64, 'packet', 30, { packSize: 1, packUnit: 'L' }),
  P('curd', 'Curd', 'தயிர்', ['thayir', 'thayiru', 'tayir', 'thairu', 'dahi', 'curd', 'yogurt'], 'Dairy', 30, 'packet', 35, { packSize: 500, packUnit: 'g' }),
  P('ghee', 'Ghee', 'நெய்', ['nei', 'ney', 'neyyi', 'ghee'], 'Dairy', 150, 'packet', 15, { packSize: 200, packUnit: 'g', lowAt: 4 }),
  P('eggs', 'Eggs', 'முட்டை', ['muttai', 'mutta', 'muttae', 'mutte', 'mottai', 'egg', 'eggs'], 'Dairy', 7, 'nos', 300, { defaultQty: 6, lowAt: 60, maxDiscount: 5 }),

  P('bread', 'Bread', 'ரொட்டி', ['rotti', 'roti', 'bread', 'bred'], 'Bakery', 45, 'packet', 25),
  P('biscuits', 'Biscuits', 'பிஸ்கட்', ['biscuit', 'biscuits', 'biskat', 'biskut', 'biscut'], 'Bakery', 30, 'packet', 50, { boxQty: 24 }),

  P('rice', 'Rice (Ponni)', 'அரிசி', ['arisi', 'arise', 'arsi', 'rice', 'ponni', 'ponni arisi'], 'Grains', 46, 'kg', 500, { defaultQty: 5, step: 1, lowAt: 50, discountRules: [{ minQty: 10, pct: 3 }, { minQty: 25, pct: 5 }], maxDiscount: 7, sackQty: 25 }),
  P('toordal', 'Toor Dal', 'துவரம் பருப்பு', ['thuvaram paruppu', 'thuvaram parupu', 'thuvaram', 'paruppu', 'parupu', 'toor dal', 'tuvar dal', 'dal', 'dhal'], 'Grains', 160, 'kg', 60, { discountRules: [{ minQty: 5, pct: 3 }], maxDiscount: 5 }),
  P('moongdal', 'Moong Dal', 'பாசிப் பருப்பு', ['paasi paruppu', 'pasi paruppu', 'pasiparuppu', 'moong dal', 'moong'], 'Grains', 130, 'kg', 30),
  P('atta', 'Atta (Wheat Flour)', 'கோதுமை மாவு', ['godhumai maavu', 'gothumai maavu', 'godhumai', 'gothumai', 'kothumai', 'atta', 'wheat flour', 'wheat'], 'Grains', 55, 'kg', 80, { discountRules: [{ minQty: 10, pct: 3 }], maxDiscount: 5 }),
  P('rava', 'Rava', 'ரவை', ['rava', 'ravai', 'sooji', 'suji', 'semolina'], 'Grains', 50, 'kg', 40),

  P('sugar', 'Sugar', 'சர்க்கரை', ['sakkarai', 'sakarai', 'sarkarai', 'cheeni', 'seeni', 'jeeni', 'sugar'], 'Grocery', 45, 'kg', 120, { discountRules: [{ minQty: 10, pct: 2 }], maxDiscount: 4, sackQty: 50 }),
  P('salt', 'Salt', 'உப்பு', ['uppu', 'salt'], 'Grocery', 25, 'kg', 80),
  P('tamarind', 'Tamarind', 'புளி', ['puli', 'pulli', 'tamarind'], 'Grocery', 180, 'kg', 20, { defaultQty: 0.25, lowAt: 3 }),
  P('chillipowder', 'Chilli Powder', 'மிளகாய் தூள்', ['milagai thool', 'milagai podi', 'milagai thul', 'milaga podi', 'chilli powder', 'chili powder'], 'Masala', 45, 'packet', 40, { packSize: 100, packUnit: 'g' }),
  P('turmeric', 'Turmeric Powder', 'மஞ்சள் தூள்', ['manjal thool', 'manjal podi', 'manjal', 'turmeric'], 'Masala', 30, 'packet', 40, { packSize: 100, packUnit: 'g' }),

  P('oil', 'Sunflower Oil', 'சூரியகாந்தி எண்ணெய்', ['ennai', 'ennei', 'yennai', 'oil', 'sunflower oil', 'sunflower', 'refined oil'], 'Oil', 150, 'L', 60, { discountRules: [{ minQty: 5, pct: 2 }], maxDiscount: 4, autoPct: 3 }),
  P('gingelly', 'Gingelly Oil', 'நல்லெண்ணெய்', ['nallennai', 'nalla ennai', 'nallaennai', 'gingelly', 'gingelly oil', 'sesame oil'], 'Oil', 380, 'L', 20, { lowAt: 4 }),

  P('tea', 'Tea Powder', 'டீ தூள்', ['tea', 'tea thool', 'tea powder', 'tee', 'chai', 'டீ'], 'Beverages', 120, 'packet', 30, { packSize: 250, packUnit: 'g' }),
  P('coffee', 'Coffee Powder', 'காபி தூள்', ['kaapi', 'kapi', 'kaapi thool', 'kapi podi', 'coffee', 'coffee powder', 'filter coffee', 'காபி'], 'Beverages', 140, 'packet', 30, { packSize: 200, packUnit: 'g' }),

  P('soap', 'Bath Soap', 'சோப்பு', ['soap', 'sopu', 'soapu', 'soppu', 'bath soap'], 'Household', 40, 'nos', 60, { lowAt: 15 }),
  P('detergent', 'Detergent Powder', 'சலவைத் தூள்', ['detergent', 'surf', 'washing powder', 'salavai thool', 'soap powder'], 'Household', 110, 'kg', 30, { lowAt: 6 }),
];

export const SEED_CUSTOMERS = [
  { id: 'lakshmi', name: 'Lakshmi Paati', ta: 'லட்சுமி பாட்டி', age: 72, kind: 'Household · elderly', area: 'Gandhi Nagar', avatar: '👵', phone: '+91 90000 10001' },
  { id: 'hostel', name: 'Sri Murugan Hostel', ta: 'ஸ்ரீ முருகன் விடுதி', kind: 'Hostel · 40 students', area: 'College Road', avatar: '🏫', phone: '+91 90000 10002' },
  { id: 'annapoorna', name: 'Annapoorna Mess', ta: 'அன்னபூர்ணா மெஸ்', kind: 'Mess · 60 meals a day', area: 'Bazaar Street', avatar: '🍛', phone: '+91 90000 10003' },
];

/** Same-category, in-stock substitute (explicit substitutes first, then nearest price). */
export function substituteFor(product, products) {
  const inStock = p => p && p.id !== product.id && p.stock > 0;
  for (const id of product.substitutes || []) {
    const s = products.find(p => p.id === id);
    if (inStock(s)) return s;
  }
  return products
    .filter(p => inStock(p) && p.category === product.category && p.unit === product.unit)
    .sort((a, b) => Math.abs(a.price - product.price) - Math.abs(b.price - product.price))[0] || null;
}

// ── Demo history ────────────────────────────────────────────
// Deterministic so the memory demos always behave the same way:
//  • Lakshmi Paati: milk every 3 days, usually with curd and bread;
//    rice 10 kg every 14 days, last bought 15 days ago (reorder reminder).
//  • Sri Murugan Hostel: bulk staples; rice 25 kg weekly, last 8 days ago.
export function seedHistory(products) {
  const today = startOfToday();
  const byDay = new Map(); // key cid|day -> items

  const add = (cid, day, productId, qty) => {
    const key = `${cid}|${day}`;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push({ productId, qty });
  };

  // Lakshmi Paati
  let k = 0;
  for (let d = -59; d <= -2; d += 3, k++) {
    add('lakshmi', d, 'milk', 1);
    if (k % 4 !== 3) add('lakshmi', d, 'curd', 1);
    if (k % 3 !== 2) add('lakshmi', d, 'bread', 1);
  }
  [-57, -43, -29, -15].forEach(d => add('lakshmi', d, 'rice', 10));
  for (let d = -58; d <= -2; d += 7) { add('lakshmi', d, 'tomato', 1); add('lakshmi', d, 'onion', 1); }
  [-50, -30, -10].forEach(d => add('lakshmi', d, 'toordal', 1));
  [-54, -42, -30, -18, -6].forEach(d => add('lakshmi', d, 'coffee', 1));
  [-45, -20].forEach(d => add('lakshmi', d, 'sugar', 1));

  // Sri Murugan Hostel
  for (let d = -60; d <= -2; d += 2) add('hostel', d, 'milk', 10);
  for (let d = -59; d <= -3; d += 4) { add('hostel', d, 'eggs', 60); add('hostel', d, 'tomato', 8); add('hostel', d, 'onion', 10); }
  for (let d = -57; d <= -8; d += 7) add('hostel', d, 'rice', 25);
  [-55, -45, -35, -25, -15, -5].forEach(d => { add('hostel', d, 'oil', 5); add('hostel', d, 'toordal', 5); });
  [-52, -38, -24, -10].forEach(d => add('hostel', d, 'atta', 10));

  // Annapoorna Mess: rice 50 kg and oil 5 L every 10 days, vegetables twice a week
  for (let d = -58; d <= -8; d += 10) { add('annapoorna', d, 'rice', 50); add('annapoorna', d, 'oil', 5); }
  for (let d = -59; d <= -3; d += 4) { add('annapoorna', d, 'onion', 8); add('annapoorna', d, 'tomato', 6); add('annapoorna', d, 'coriander', 5); }

  const orders = [];
  let n = 0;
  const entries = [...byDay.entries()].sort((a, b) => Number(a[0].split('|')[1]) - Number(b[0].split('|')[1]));
  for (const [key, items] of entries) {
    const [cid, dayStr] = key.split('|');
    const day = Number(dayStr);
    const hour = cid === 'lakshmi' ? 8 + (Math.abs(day) % 3) : 6 + (Math.abs(day) % 2);
    const ts = today + day * DAY + hour * 3600000 + (Math.abs(day * 7) % 50) * 60000;
    const lines = items.map(({ productId, qty }) => {
      const p = products.find(x => x.id === productId);
      const gross = round(qty * p.price);
      return { productId, name: p.name, ta: p.ta, qty, unit: p.unit, price: p.price, discountPct: 0, gross, disc: 0, net: gross };
    });
    const subtotal = round(lines.reduce((s, l) => s + l.gross, 0));
    n++;
    orders.push({
      id: 'VM-' + String(n).padStart(4, '0'), customerId: cid, items: lines,
      subtotal, discount: 0, total: subtotal, status: 'Delivered', ts, channel: 'history',
      history: [{ status: 'Delivered', ts }],
    });
  }
  return orders;
}
