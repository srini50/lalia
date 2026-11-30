// lexicon.js — language packs for the rule-based parser.
//
// Each pack contributes number words, fractions, units, intent words, fillers and
// suffixes. To add Telugu, Malayalam, Hindi or Kannada later, write another pack in
// the same shape and add it to ACTIVE_PACKS. Nothing else in the parser changes.

const tamilRoman = {
  numbers: {
    onnu: 1, onru: 1, ondru: 1, oru: 1, ore: 1, orey: 1, onu: 1,
    rendu: 2, randu: 2, irandu: 2, rende: 2,
    moonu: 3, munu: 3, moonru: 3, moondru: 3,
    naalu: 4, nalu: 4, naangu: 4, nangu: 4,
    anju: 5, anchu: 5, ainthu: 5, aindhu: 5, ainju: 5,
    aaru: 6, aru: 6,
    ezhu: 7, elu: 7, yezhu: 7, ezu: 7,
    ettu: 8, yettu: 8,
    ombodhu: 9, ombadhu: 9, onbadhu: 9, onpathu: 9, ombothu: 9,
    pathu: 10, padhu: 10, paththu: 10,
    pannendu: 12, panirendu: 12, padhinanju: 15, pathinanju: 15,
    iruvathu: 20, irupathu: 20, iruvadhu: 20, irubathu: 20,
    iruvathanju: 25, irupathanju: 25, iruvathiyanju: 25, irubathanju: 25,
    muppathu: 30, narpathu: 40, naarpathu: 40, aimbathu: 50, aimpathu: 50, ambathu: 50, arubathu: 60, aruvathu: 60,
    ezhupathu: 70, ezhuvathu: 70, enbathu: 80, embathu: 80, thonnooru: 90, thonnuru: 90, nooru: 100,
    pathinonnu: 11, pathimoonu: 13, pathinaalu: 14, pathinaaru: 16, pathinezhu: 17, pathinettu: 18, pathombodhu: 19,
    irunooru: 200, munnooru: 300, naanooru: 400, ainooru: 500, aayiram: 1000,
    onnarai: 1.5, onnara: 1.5, onnerai: 1.5, rendarai: 2.5, randarai: 2.5, moonarai: 3.5,
  },
  fractions: { kaal: 0.25, arai: 0.5, ara: 0.5, mukkal: 0.75, mukaal: 0.75 },
  units: {
    kilo: 'kg', kilos: 'kg', kelo: 'kg', gram: 'g', graam: 'g', litre: 'L', littar: 'L',
    paket: 'packet', pocket: 'packet', pakket: 'packet', dazan: 'dozen', dajan: 'dozen',
    kattu: 'bunch',
    moota: 'sack', mootai: 'sack', moottai: 'sack', petti: 'box', pethi: 'box', petty: 'box',
  },
  // Trade talk between the shop and vendors: never a product name.
  trade: [
    'rate', 'ratu', 'vilai', 'velai', 'rooba', 'roopa', 'rupa', 'ruba', 'rubai', 'rupees', 'rupee', 'rs',
    'enna', 'evlo', 'evvalavu', 'sonnaru', 'sonnar', 'sonnanga', 'sonninga', 'sonnaanga', 'sonnadhu', 'dhan', 'than',
    'tharuviya', 'tharuveengala', 'tharuvingala', 'tharalama', 'tharen', 'tharom', 'kudupiya', 'kudupeengala',
    'final', 'fix', 'fixed', 'last', 'remove', 'eduthudu', 'eduthuru', 'thookidu', 'serthu', 'serthuko', 'serthukonga',
    'anuppuren', 'anupuren', 'anuppurom', 'anuppiten', 'varum', 'vandhudum', 'vandhuchu', 'vanthuchu', 'vandhadhu',
    'vandhathu', 'vandhurukku', 'vanthirukku', 'kaalai', 'kalaila', 'madhiyam', 'mathiyam', 'sayangalam', 'maalai',
    'raathiri', 'naalai', 'naalanniku', 'nalanniku', 'naalanaikku', 'inniki', 'innaikku', 'ippo', 'full', 'fulla',
    'muzhusa', 'ellame', 'kuduthachu', 'kuduthen', 'kudutheen', 'kuduthanga', 'kattiten', 'kattinen', 'anuppinaanga',
    'anuppinanga', 'baaki', 'baki', 'kadan', 'kadana', 'traders', 'trader', 'agency', 'agencies', 'mill', 'distributors',
    'distributor', 'mandi', 'paati', 'damage', 'damaged', 'leak', 'nanaindhu', 'order', 'po', 'bill', 'billu', 'paavam',
  ],
  confirm: ['seri', 'sari', 'sariyaa', 'aamam', 'aama', 'aamaa', 'ama', 'podunga', 'podu', 'confirmu'],
  cancel: ['venam', 'venaam', 'vendam', 'vendaam', 'vendaa', 'venaa', 'illa', 'illai', 'vendaampa'],
  discount: ['kammi', 'kamm', 'kurainga', 'korainga', 'kuraichu', 'korachu', 'koranja', 'kuraikka', 'koraikka', 'thallupadi', 'kammiya'],
  more: ['innum', 'inum', 'innu'],
  complaint: {
    quality: ['azhugi', 'azhugiya', 'azhugidichu', 'alugi', 'aluki', 'kettu', 'kettupochu', 'ketta', 'kettupoyiduchu', 'pazhasu', 'palasu', 'naaram', 'udanju', 'odanju'],
    late: ['lateah', 'lata', 'thamadham', 'thamatham', 'lettu'],
    wrong_item: ['thappu', 'thapu', 'thappa', 'maari', 'mari', 'vera'],
    missing: ['varala', 'varalai', 'varalla', 'varale', 'kaanom', 'kanom', 'illama'],
  },
  fillers: [
    'venum', 'vendum', 'veenum', 'venumnga', 'venunga', 'kudunga', 'kodunga', 'kudu', 'kodu', 'anuppunga',
    'anupunga', 'enakku', 'ennaku', 'enaku', 'konjam', 'koncham', 'edutha', 'eduthaa', 'eduthaal',
    'vanginaa', 'vaanginaa', 'pannuveengala', 'pannunga', 'pannu', 'panna', 'pannalama', 'mudiyuma',
    'irukka', 'irukaa', 'irukku', 'anna', 'akka', 'thambi', 'amma', 'appa', 'paati', 'paatti', 'thatha', 'ma', 'pa', 'da',
    'innaiku', 'indru', 'naalaikku', 'nalaikku', 'kaalaila', 'saayangalam', 'veetuku', 'veettuku',
    'vaanga', 'vaangu', 'vangu', 'thaan', 'dhaan', 'mattum', 'podhum', 'pothum', 'irundhuchu',
    'irundhadhu', 'irunthuchu', 'vandhuchu', 'vanthuchu', 'vandhadhu', 'vandhu', 'nalla', 'kooda', 'unga',
    'enga', 'namma', 'vanakkam', 'ellam', 'adhu', 'idhu', 'oda', 'ku', 'la', 'le', 'ah', 'aa', 'nu', 'ngo', 'nga',
    'pochu', 'aachu', 'aayiduchu', 'iruku', 'sollunga', 'solren', 'vechu', 'vaikka', 'kondu', 'kondu',
  ],
  separators: ['apram', 'aprom', 'apparam', 'appuram', 'matrum', 'innoru'],
  suffixes: ['yum', 'vum', 'um', 'ah', 'aa', 'la', 'le', 'ku', 'oda', 'a'],
};

const tamilScript = {
  numbers: {
    'ஒன்று': 1, 'ஒன்னு': 1, 'ஒண்ணு': 1, 'ஒரு': 1, 'இரண்டு': 2, 'ரெண்டு': 2, 'மூன்று': 3, 'மூணு': 3,
    'நான்கு': 4, 'நாலு': 4, 'ஐந்து': 5, 'அஞ்சு': 5, 'ஆறு': 6, 'ஏழு': 7, 'எட்டு': 8, 'ஒன்பது': 9,
    'பத்து': 10, 'இருபது': 20, 'இருபத்தைந்து': 25, 'இருபத்தஞ்சு': 25, 'ஐம்பது': 50, 'நூறு': 100,
  },
  fractions: { 'கால்': 0.25, 'அரை': 0.5, 'முக்கால்': 0.75 },
  units: { 'கிலோ': 'kg', 'கிராம்': 'g', 'லிட்டர்': 'L', 'பாக்கெட்': 'packet', 'டஜன்': 'dozen', 'கட்டு': 'bunch', 'மூட்டை': 'sack', 'பெட்டி': 'box' },
  trade: ['ரேட்', 'விலை', 'ரூபாய்', 'என்ன', 'எவ்வளவு', 'சொன்னாரு', 'தான்', 'நாளைக்கு', 'காலையில', 'வந்துச்சு', 'அழுகி'],
  confirm: ['சரி', 'ஆமா', 'ஆமாம்', 'ஓகே', 'போடுங்க'],
  cancel: ['வேண்டாம்', 'வேணாம்', 'வேணா', 'இல்லை', 'இல்ல'],
  discount: ['கம்மி', 'குறைச்சு', 'குறைத்து', 'தள்ளுபடி', 'டிஸ்கவுண்ட்'],
  more: ['இன்னும்'],
  complaint: {
    quality: ['அழுகி', 'அழுகிய', 'கெட்டு', 'கெட்டுப்போச்சு', 'பழசு'],
    late: ['லேட்', 'லேட்டா', 'தாமதம்', 'தாமதமாக'],
    wrong_item: ['தப்பு', 'தவறு', 'மாறி', 'வேற'],
    missing: ['வரல', 'வரவில்லை', 'காணோம்'],
  },
  fillers: ['வேணும்', 'வேண்டும்', 'கொடுங்க', 'குடுங்க', 'அனுப்புங்க', 'எனக்கு', 'கொஞ்சம்', 'இருந்துச்சு', 'வந்துச்சு', 'போதும்', 'மட்டும்', 'பண்ணுங்க'],
  separators: ['அப்புறம்', 'மற்றும்'],
  suffixes: ['யும்', 'வும்', 'உம்', 'ும்'],
};

const english = {
  numbers: {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
    a: 1, an: 1,
  },
  fractions: { half: 0.5, quarter: 0.25 },
  units: {
    kg: 'kg', kgs: 'kg', kilogram: 'kg', kilograms: 'kg', g: 'g', gm: 'g', gms: 'g', gr: 'g', grams: 'g',
    l: 'L', ltr: 'L', liter: 'L', liters: 'L', litres: 'L', lit: 'L', ml: 'ml',
    packet: 'packet', packets: 'packet', pkt: 'packet', pack: 'packet', packs: 'packet',
    dozen: 'dozen', dozens: 'dozen', nos: 'nos', number: 'nos', piece: 'nos', pieces: 'nos', pcs: 'nos', pc: 'nos',
    bunch: 'bunch', bunches: 'bunch', sack: 'sack', sacks: 'sack', bag: 'sack', bags: 'sack',
    box: 'box', boxes: 'box', carton: 'box', cartons: 'box',
  },
  trade: ['rate', 'price', 'quote', 'quoted', 'said', 'tell', 'what', 'how', 'much', 'per', 'final', 'remove', 'delete',
    'arrived', 'received', 'delivered', 'paid', 'payment', 'credit', 'due', 'bill', 'invoice', 'morning', 'evening', 'afternoon'],
  confirm: ['ok', 'okay', 'okey', 'yes', 'yeah', 'yep', 'confirm', 'confirmed', 'sure', 'done', 'correct', 'right', 'haan'],
  cancel: ['no', 'nope', 'cancel', 'dont', 'remove', 'stop'],
  discount: ['discount', 'discont', 'less', 'offer', 'concession', 'reduce', 'cheaper', 'percent'],
  more: ['more', 'extra', 'further'],
  complaint: {
    quality: ['rotten', 'rot', 'spoiled', 'spoilt', 'damaged', 'broken', 'stale', 'bad', 'smell', 'smelling', 'expired', 'leaking'],
    late: ['late', 'delay', 'delayed', 'slow'],
    wrong_item: ['wrong', 'different', 'mistake'],
    missing: ['missing', 'didnt', 'not received', 'never'],
  },
  fillers: [
    'please', 'pls', 'plz', 'give', 'me', 'i', 'want', 'need', 'send', 'order', 'some', 'of', 'the', 'for', 'to',
    'is', 'was', 'it', 'my', 'you', 'can', 'get', 'add', 'today', 'tomorrow', 'morning', 'evening', 'delivery',
    'sir', 'madam', 'hi', 'hello', 'ji', 'fresh', 'good', 'enough', 'only', 'just', 'that', 'this', 'with', 'came',
    'come', 'also', 'little', 'bit', 'very', 'in', 'on', 'at', 'vel', 'mart', 'shop', 'anna', 'pannunga', 'tin', 'dabba',
  ],
  separators: ['and', 'then', 'plus', 'also', '&'],
  suffixes: [],
};

// Future packs (disabled): telugu, malayalam, hindi, kannada — same shape as above.
const ACTIVE_PACKS = [tamilRoman, tamilScript, english];

function merge(field) {
  const out = new Map();
  for (const pack of ACTIVE_PACKS) for (const [k, v] of Object.entries(pack[field] || {})) out.set(k, v);
  return out;
}
const set = field => new Set(ACTIVE_PACKS.flatMap(p => p[field] || []));

// Spoken glued forms of 21–99: "irupathettu" (28), "irupathaaru" (26), "ezhupathanju" (75)…
const GLUE_TENS = { irupath: 20, muppath: 30, naarpath: 40, aimbath: 50, arubath: 60, ezhupath: 70, enbath: 80 };
const GLUE_UNITS = { onnu: 1, rendu: 2, moonu: 3, naalu: 4, anju: 5, aaru: 6, ezhu: 7, ettu: 8, ombodhu: 9 };
for (const [stem, t] of Object.entries(GLUE_TENS)) {
  for (const [u, n] of Object.entries(GLUE_UNITS)) {
    tamilRoman.numbers[stem + u] ??= t + n;
    tamilRoman.numbers[stem + 'i' + u] ??= t + n;
  }
}

const complaint = {};
for (const pack of ACTIVE_PACKS) {
  for (const [type, words] of Object.entries(pack.complaint || {})) {
    complaint[type] = complaint[type] || new Set();
    words.forEach(w => complaint[type].add(w));
  }
}

export const LEX = {
  NUMBERS: merge('numbers'),
  FRACTIONS: merge('fractions'),
  UNITS: merge('units'),
  CONFIRM: set('confirm'),
  CANCEL: set('cancel'),
  DISCOUNT: set('discount'),
  MORE: set('more'),
  COMPLAINT: complaint,
  FILLERS: new Set([...set('fillers'), ...set('trade')]),
  TRADE: set('trade'),
  SEPARATORS: set('separators'),
  SUFFIXES: [...new Set(ACTIVE_PACKS.flatMap(p => p.suffixes || []))].sort((a, b) => b.length - a.length),
};

// "a"/"an" count as 1 only in front of a unit ("a kilo"); the parser handles that.
export const WEAK_NUMBERS = new Set(['a', 'an']);

const INTENT = new Set([
  ...LEX.CONFIRM, ...LEX.CANCEL, ...LEX.DISCOUNT, ...LEX.MORE,
  ...Object.values(LEX.COMPLAINT).flatMap(s => [...s]),
]);

/** True for any word the lexicon already understands (never treated as a product). */
export function isLexical(t) {
  return LEX.NUMBERS.has(t) || LEX.FRACTIONS.has(t) || LEX.UNITS.has(t) || LEX.FILLERS.has(t) ||
    LEX.SEPARATORS.has(t) || INTENT.has(t);
}
export const isIntentWord = t => INTENT.has(t);
