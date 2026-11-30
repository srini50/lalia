// customer.js — WhatsApp-style customer chat (mobile frame) and demo side panel.

import * as store from './store.js';
import * as engine from './engine.js';
import * as voice from './voice.js';
import { LANGS, T, pname } from './i18n.js';
import { profile, coPurchase } from './memory.js';
import { offerCardHtml } from './offercard.js';
import * as stt from './stt.js';
import { $, esc, rupee, fmtQty, clock, toast, markUnclear } from './utils.js';

const SCENARIOS = [
  { tag: 'a', title: 'Basic order', text: 'Rendu kilo thakkali, oru litre paal, anju muttai venum' },
  { tag: 'b', title: 'Fractions', text: 'Kaal kilo vengayam, arai kilo urulaikizhangu' },
  { tag: 'c', title: 'Out of stock', text: 'Aavin paal rendu packet' },
  { tag: 'd', title: 'Bulk discount', text: '25 kilo arisi edutha konjam kammi pannuveengala?' },
  { tag: 'e', title: 'Complaint', text: 'Thakkali azhugi irundhuchu, paal late ah vandhuchu' },
  { tag: 'f', title: 'Memory suggestion', text: 'Paal oru litre' },
  { tag: 'g', title: 'Noisy / misheard', text: 'Rendu palk, oru kilo takkaali, oru packet maggi' },
  { tag: 'h', title: 'Correction', text: 'Thakkali onnu kilo podhum' },
  { tag: 'i', title: 'Remove an item', text: 'Muttai venam' },
  { tag: 'j', title: 'Ask for more discount', text: 'Innum konjam kammi pannunga, 10 percent' },
  { tag: 'l', title: 'Haggle (no number)', text: 'Innum konjam kammi panna mudiyuma?' },
  { tag: 'm', title: 'Oil tin: Lalia\'s own limit', text: 'Anju litre ennai tin, kammi pannuveengala?' },
  { tag: 'k', title: 'Say yes', text: 'Seri' },
];

const VIA = { mic: ['mic-fill', 'voice'], text: ['keyboard', 'typed'], demo: ['play-circle', 'demo'] };

let chatEl, lastCount = -1, lastCid = null, mic = null, pressAt = 0, tapMode = false;
const S = () => store.get();
const L = () => S().settings.lang;
const t = key => T(L(), key);
const visible = () => !$('#customerView').hidden;

export function init() {
  chatEl = $('#chat');

  $('#composer').addEventListener('submit', e => {
    e.preventDefault();
    const input = $('#textInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    voice.stopSpeaking();
    const cid = S().settings.customerId;
    const id = engine.handleUserInput(cid, text, { via: 'text' });
    if (id) stt.attachEnglish(text, () => engine.session(cid).messages.find(m => m.id === id));
  });

  setupMic();

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-cmd],[data-scenario],[data-lang],[data-cust],[data-replay],[data-speak],[data-asr]');
    if (!el || !el.closest('#customerView')) return;
    const cid = S().settings.customerId;
    if (el.dataset.cmd) { voice.stopSpeaking(); engine.command(cid, el.dataset.cmd, el.dataset.msg); return; }
    if (el.dataset.scenario) {
      const sc = SCENARIOS.find(x => x.tag === el.dataset.scenario);
      voice.stopSpeaking();
      const id = engine.handleUserInput(cid, sc.text, { via: 'demo' });
      if (id) stt.attachEnglish(sc.text, () => engine.session(cid).messages.find(m => m.id === id));
      return;
    }
    if (el.dataset.lang) { store.update(s => { s.settings.lang = el.dataset.lang; }); return; }
    if (el.dataset.cust) {
      voice.stopSpeaking();
      store.update(s => { s.settings.customerId = el.dataset.cust; });
      engine.ensureGreeting(el.dataset.cust);
      return;
    }
    if (el.dataset.asr) { store.update(s => { s.settings.asrLang = el.dataset.asr; }); return; }
    const ses = engine.session(cid);
    const m = ses.messages.find(x => x.id === (el.dataset.replay || el.dataset.speak));
    if (!m) return;
    voice.stopSpeaking();
    if (el.dataset.replay && m.from === 'user') voice.replay(m.id, m.transcript);
    else speakMsg(m);
  });

  stt.onStatus(() => render());
  voice.onSpeakingChange(on => { $('#phStatus').textContent = on ? t('speaking') : (mic ? t('thinking') : t('online')); });
  voice.setMuted(S().settings.muted);
}

// ── Mic: hold to talk (or tap once to start, tap again to send) ──
function setupMic() {
  const btn = $('#micBtn');
  btn.addEventListener('contextmenu', e => e.preventDefault());
  btn.addEventListener('pointerdown', e => {
    e.preventDefault();
    if (mic && tapMode) { stopMic(); return; }
    if (mic) return;
    pressAt = Date.now();
    try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    startMic();
  });
  btn.addEventListener('pointerup', () => {
    if (!mic || tapMode) return;
    if (Date.now() - pressAt < 350) { tapMode = true; $('#recLabel').textContent = t('tap_mode'); return; }
    stopMic();
  });
  btn.addEventListener('pointercancel', () => { if (mic && !tapMode) stopMic(); });
  btn.addEventListener('keydown', e => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); if (!mic) { pressAt = Date.now(); startMic(); } }
  });
  btn.addEventListener('keyup', e => { if ((e.key === ' ' || e.key === 'Enter') && mic) { e.preventDefault(); stopMic(); } });
}

function startMic() {
  if (!voice.canListen) {
    toast('Voice input needs Chrome or Edge. Type, or use the demo scenarios.');
    return;
  }
  voice.stopSpeaking();
  tapMode = false;
  const cid = S().settings.customerId;
  $('#recOverlay').hidden = false;
  $('#recLabel').textContent = t('listening');
  $('#recInterim').textContent = '';
  $('#micBtn').classList.add('recording');
  $('#phStatus').textContent = t('thinking');
  mic = voice.listen({
    lang: S().settings.asrLang,
    onInterim: text => { $('#recInterim').textContent = text; },
    onFinal: (text, meta) => {
      endMicUi();
      if (!text) { toast("Didn't catch that. Hold the mic and speak again."); return; }
      const id = engine.handleUserInput(cid, text, { via: 'mic', duration: meta.duration, provider: meta.provider, confidence: meta.confidence, unclear: meta.unclear });
      if (id && meta.audioUrl) voice.attachRecording(id, meta.audioUrl);
      if (id) stt.attachEnglish(text, () => engine.session(cid).messages.find(m => m.id === id));
    },
    onError: err => {
      if (err === 'fallback') store.quiet(s => { s.settings.asrLang = 'en-IN'; });
      toast(voice.micError(err));
    },
  });
}

function stopMic() {
  if (!mic) return;
  $('#recLabel').textContent = '…';
  mic.stop();
}

function endMicUi() {
  mic = null;
  tapMode = false;
  $('#recOverlay').hidden = true;
  $('#micBtn').classList.remove('recording');
  $('#phStatus').textContent = t('online');
}

// ── Rendering ───────────────────────────────────────────────
export function render() {
  if (!visible()) return;
  const s = S();
  const cid = s.settings.customerId;
  engine.ensureGreeting(cid);
  renderLang();
  renderCustomers();
  renderScenarios();
  renderMemory();
  renderVoiceInfo();
  renderChat();
  $('#textInput').placeholder = t('type_here');
  $('#micBtn').setAttribute('aria-label', t('hold'));
  $('#micBtn').title = t('hold');
  $('#muteBtn').innerHTML = `<i class="bi bi-volume-${s.settings.muted ? 'mute' : 'up'}-fill"></i>`;
  speakPending();
}

function renderLang() {
  $('#langSwitch').innerHTML = Object.entries(LANGS).filter(([, v]) => !v.disabled).map(([k, v]) =>
    `<button role="radio" aria-checked="${k === L()}" class="lang-btn ${k === L() ? 'on' : ''}" data-lang="${k}">${v.label}</button>`).join('');
}

function renderCustomers() {
  const s = S();
  $('#custList').innerHTML = s.customers.map(c => `
    <button class="cust ${c.id === s.settings.customerId ? 'on' : ''}" data-cust="${c.id}">
      <span class="cust-av">${c.avatar}</span>
      <span class="cust-txt"><strong>${esc(c.name)}</strong><small>${esc(c.kind)}${c.age ? ` · ${c.age} yrs` : ''} · ${esc(c.area)}</small></span>
    </button>`).join('');
}

let scenariosDone = false;
function renderScenarios() {
  if (scenariosDone) return;
  scenariosDone = true;
  $('#scenarios').innerHTML = SCENARIOS.map(sc => `
    <button class="scenario" data-scenario="${sc.tag}">
      <span class="sc-tag">${sc.tag}</span>
      <span class="sc-body"><strong>${sc.title}</strong><span>“${esc(sc.text)}”</span></span>
      <i class="bi bi-send"></i>
    </button>`).join('');
}

function renderMemory() {
  const s = S();
  const cid = s.settings.customerId;
  const pr = profile(s, cid);
  const P = id => s.products.find(p => p.id === id);
  const top = pr.regulars[0];
  const co = top ? coPurchase(s, cid, [top.pid]) : null;
  $('#memoryPanel').innerHTML = `
    <p class="mem-line"><i class="bi bi-clock-history"></i> ${pr.orders} past orders${pr.last ? ` · last ${new Date(pr.last.ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}</p>
    <p class="mem-sub">Regular items</p>
    <div class="chips">${pr.regulars.map(r => `<span class="chip">${esc(P(r.pid)?.name || r.pid)} <b>×${r.n}</b></span>`).join('')}</div>
    ${co ? `<p class="mem-sub">Bought together</p><p class="mem-line"><i class="bi bi-link-45deg"></i> ${esc(P(co.base).name)} → ${co.items.map(id => esc(P(id).name)).join(', ')}</p>` : ''}
    <p class="mem-sub">Reorder due</p>
    ${pr.due.length ? pr.due.slice(0, 3).map(d => `<p class="mem-line due"><i class="bi bi-alarm"></i> ${esc(P(d.pid).name)}: ${d.days} days since last (usually every ${d.avg})</p>`).join('') : '<p class="mem-line muted">Nothing due</p>'}`;
}

function renderVoiceInfo() {
  const s = S();
  const asr = s.settings.asrLang;
  const server = stt.status.providers.map(stt.providerName).join(' → ');
  $('#voiceInfo').innerHTML = `
    <p><i class="wi-whisper" aria-hidden="true"></i> Speech-to-text: ${server ? `<b>${esc(server)}</b> (server)${voice.canListen ? ', browser as fallback' : ''}` : voice.canListen ? '<b>browser</b> <span class="muted">(Wispr Flow / Whisper key not set: add WISPR_API_KEY / OPENAI_API_KEY in .env)</span>' : '<b class="warn-text">not supported here</b> (use Chrome/Edge)'}</p>
    <p><i class="bi bi-translate"></i> Translation: ${stt.status.translate ? `<b>${esc(stt.status.translate)}</b>` : '<span class="muted">key not set (add OPENAI_API_KEY in .env)</span>'}</p>
    <div class="seg">
      <span>Mic language</span>
      <button class="${asr === 'ta-IN' ? 'on' : ''}" data-asr="ta-IN">ta-IN</button>
      <button class="${asr === 'en-IN' ? 'on' : ''}" data-asr="en-IN">en-IN</button>
    </div>
    <p><i class="bi bi-volume-up"></i> Tamil voice: ${voice.hasTamilVoice() ? '<b>installed</b>' : 'not found, so Tamil replies are read in Tanglish with an Indian-English voice'}</p>
    <p class="muted">Hold the mic to talk, or tap once to start and again to send.</p>`;
}

function bars(id) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return Array.from({ length: 26 }, (_, i) => { h = (h * 1103515245 + 12345) >>> 0; return `<i style="height:${30 + (h % 70)}%"></i>`; }).join('');
}
const dur = s => `0:${String(s).padStart(2, '0')}`;

function actionsHtml(m) {
  if (!m.actions) return '';
  return `<div class="actions">${m.actions.map(a => {
    const chosen = m.chosen === a.cmd;
    return `<button class="act ${a.tone || ''} ${chosen ? 'chosen' : ''}" data-cmd="${esc(a.cmd)}" data-msg="${m.id}" ${m.done ? 'disabled' : ''}>${chosen ? '<i class="bi bi-check2"></i> ' : ''}${esc(a.label)}</button>`;
  }).join('')}</div>`;
}

function cardHtml(m) {
  const s = S();
  const c = m.card;
  const P = id => s.products.find(p => p.id === id);
  const ok = c.lines.filter(l => l.status === 'ok');
  const other = c.lines.filter(l => l.status !== 'ok');
  const blocking = other.some(l => l.status === 'clarify');
  const statusLabel = { clarify: t('needs_answer'), oos: t('out_of_stock'), unknown: t('unknown_item') };

  const okRows = ok.map(l => {
    const p = P(l.productId) || { name: '?', ta: '' };
    const chips = [
      l.conf < 0.97 ? `<span class="tag warn">${t('heard')} “${esc(l.raw)}” · ${Math.round(l.conf * 100)}%</span>` : '',
      l.assumed ? `<span class="tag">${t('default_qty')}</span>` : '',
      l.discountPct ? `<span class="tag good">−${l.discountPct}%</span>` : '',
    ].join('');
    const steppers = m.active && m.editing ? `
      <div class="step">
        <button data-cmd="step:${l.lid}:-1" data-msg="${m.id}" aria-label="Less">−</button>
        <button data-cmd="step:${l.lid}:1" data-msg="${m.id}" aria-label="More">+</button>
        <button class="rm" data-cmd="rm:${l.lid}" data-msg="${m.id}" aria-label="Remove"><i class="bi bi-x-lg"></i></button>
      </div>` : '';
    return `
      <div class="ol">
        <div class="ol-main">
          <div class="ol-name"><span class="ol-local">${esc(l.raw)}</span><i class="bi bi-arrow-right-short"></i><strong>${esc(p.name)}</strong> <span class="ta">${esc(p.ta)}</span></div>
          <div class="ol-sub">${fmtQty(l.qty, l.unit)} × ${rupee(l.price)}${chips ? ` ${chips}` : ''}</div>
        </div>
        <div class="ol-total">${l.disc ? `<s>${rupee(l.gross)}</s>` : ''}${rupee(l.net)}</div>
        ${steppers}
      </div>`;
  }).join('');

  const otherRows = other.length ? `
    <div class="ol-pending-head">${t('not_added')}</div>
    ${other.map(l => `<div class="ol pending"><span class="ol-local">${esc(l.raw)}</span><i class="bi bi-arrow-right-short"></i><em>${l.status === 'oos' ? esc(P(l.productId)?.name || '') + ' · ' : ''}${statusLabel[l.status]}</em></div>`).join('')}` : '';

  let foot = '';
  if (m.active) {
    foot = m.editing
      ? `<div class="card-actions"><button class="act primary big" data-cmd="edit-done" data-msg="${m.id}"><i class="bi bi-check2"></i> ${t('btn_done')}</button></div>`
      : `<div class="card-actions">
          <button class="act primary big" data-cmd="confirm" data-msg="${m.id}" ${blocking || !ok.length ? 'disabled' : ''}><i class="bi bi-check2-circle"></i> ${t('btn_confirm')}</button>
          <button class="act big" data-cmd="edit" data-msg="${m.id}"><i class="bi bi-pencil"></i> ${t('btn_edit')}</button>
          <button class="act ghost" data-cmd="cancel" data-msg="${m.id}">${t('btn_cancel')}</button>
        </div>${blocking ? `<p class="hint">${t('answer_first')}</p>` : ''}`;
  } else {
    const stamp = { confirmed: `<i class="bi bi-patch-check-fill"></i> ${t('confirmed_stamp')} · ${m.orderId}`, updated: `<i class="bi bi-arrow-down"></i> ${t('updated_stamp')}`, cancelled: `<i class="bi bi-x-circle"></i> ${t('cancelled_stamp')}` }[m.stamp] || '';
    foot = `<div class="stamp ${m.stamp}">${stamp}</div>`;
  }

  return `
    <div class="ocard-c ${m.active ? '' : 'inactive'}">
      <div class="oc-head"><i class="bi bi-receipt"></i> ${t('card_title')}</div>
      ${okRows}${otherRows}
      <div class="oc-totals">
        ${c.discount ? `<div><span>${t('subtotal')}</span><span>${rupee(c.subtotal)}</span></div><div class="good"><span>${t('discount')}</span><span>−${rupee(c.discount)}</span></div>` : ''}
        <div class="grand"><span>${t('total')}</span><span>${rupee(c.total)} <button type="button" class="say-btn" data-say-amount="${c.total}" data-say-label="total" title="${esc(t('speak_amount'))}" aria-label="${esc(t('speak_amount'))}"><i class="bi bi-volume-up-fill"></i></button></span></div>
      </div>
      ${foot}
    </div>`;
}

function msgHtml(m) {
  if (m.from === 'user' && m.kind === 'tap') {
    return `<div class="row me"><div class="bubble me tap">${esc(m.text)}<span class="meta">${clock(m.ts)} <i class="bi bi-check2-all"></i></span></div></div>`;
  }
  if (m.from === 'user') {
    const [icon, label] = VIA[m.via] || VIA.text;
    return `
      <div class="row me"><div class="bubble me voice">
        <div class="vn">
          <button class="vn-play" data-replay="${m.id}" aria-label="Play voice note"><i class="bi bi-play-fill"></i></button>
          <div class="vn-wave">${bars(m.id)}</div>
          <span class="vn-dur">${dur(m.duration || 2)}</span>
        </div>
        <div class="transcript">${markUnclear(m.transcript, m.unclear)}</div>
        ${m.en ? `<div class="translation"><span>EN</span> ${esc(m.en)}</div>` : ''}
        <span class="meta"><i class="bi bi-${icon}"></i> ${label}${m.stt && m.stt !== 'browser' ? ` · ${esc(stt.providerName(m.stt))}` : ''}${m.confidence != null ? ` · ${Math.round(m.confidence * 100)}%` : ''} · ${clock(m.ts)} <i class="bi bi-check2-all"></i></span>
      </div></div>`;
  }
  const speakBtn = `<button class="spk" data-speak="${m.id}" aria-label="Read aloud"><i class="bi bi-volume-up"></i></button>`;
  if (m.kind === 'offer') {
    const th = S().threads.find(x => x.id === m.threadId);
    const o = th?.offers.find(x => x.id === m.offerId);
    const card = th && o ? offerCardHtml(th, o, { lbl: t, item: offerItem(th) }) : '';
    if (m.from === 'shop') {
      return `
        <div class="row bot"><div class="bubble shop wide">
          <div class="shop-head"><i class="bi bi-shop"></i> ${t('shop_name')}</div>
          <div class="vn">
            <button class="vn-play" data-speak="${m.id}" aria-label="Play"><i class="bi bi-play-fill"></i></button>
            <div class="vn-wave">${bars(m.id)}</div>
            <span class="vn-dur">${dur(Math.max(3, Math.round((m.say || m.text).split(/\s+/).length * 0.45)))}</span>
          </div>
          ${m.quote ? `<div class="quote">“${esc(m.quote)}”</div>` : ''}
          <div class="btext">${esc(m.text)}</div>
          ${card}
          ${actionsHtml(m)}
          <span class="meta">${clock(m.ts)}</span>
        </div></div>`;
    }
    return `
      <div class="row bot"><div class="bubble bot wide">
        <div class="btext">${esc(m.text)}</div>
        ${card}
        ${actionsHtml(m)}
        <span class="meta">${speakBtn} ${clock(m.ts)}</span>
      </div></div>`;
  }
  if (m.from === 'shop') {
    return `
      <div class="row bot"><div class="bubble shop">
        <div class="shop-head"><i class="bi bi-shop"></i> ${t('shop_name')}</div>
        <div class="vn">
          <button class="vn-play" data-speak="${m.id}" aria-label="Play"><i class="bi bi-play-fill"></i></button>
          <div class="vn-wave">${bars(m.id)}</div>
          <span class="vn-dur">${dur(Math.max(2, Math.round(m.text.split(/\s+/).length * 0.5)))}</span>
        </div>
        <div class="btext">${esc(m.text)}</div>
        ${actionsHtml(m)}
        <span class="meta">${clock(m.ts)}</span>
      </div></div>`;
  }
  const doc = m.billDoc ? `<button type="button" class="doc-chip" data-bill-pdf="${m.billDoc}"><i class="bi bi-file-earmark-pdf-fill"></i> ${t('bill_pdf')} · ${m.billDoc}</button>` : '';
  const body = m.kind === 'card' ? `<div class="btext">${esc(m.text)}</div>${cardHtml(m)}` : `<div class="btext">${esc(m.text)}</div>${doc}`;
  return `
    <div class="row bot"><div class="bubble bot ${m.kind === 'card' ? 'wide' : ''} ${m.expired ? 'expired' : ''}">
      ${body}
      ${actionsHtml(m)}
      <span class="meta">${speakBtn} ${clock(m.ts)}</span>
    </div></div>`;
}

function renderChat() {
  const s = S();
  const cid = s.settings.customerId;
  const ses = engine.session(cid);
  const nearBottom = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 120;
  chatEl.innerHTML = `<div class="day-chip">Today</div>` + ses.messages.map(msgHtml).join('');
  if (ses.messages.length !== lastCount || cid !== lastCid || nearBottom) {
    requestAnimationFrame(() => { chatEl.scrollTop = chatEl.scrollHeight; });
  }
  lastCount = ses.messages.length;
  lastCid = cid;
}

function offerItem(th) {
  const s = S();
  if (th.lines.length === 1) {
    const l = th.lines[0];
    return `${fmtQty(l.qty, l.unit)} ${pname(s.products.find(p => p.id === l.productId), L())}`;
  }
  return th.lines.map(l => `${pname(s.products.find(p => p.id === l.productId), L())} ${fmtQty(l.qty, l.unit)}`).join(' · ');
}

/** Offers are spoken from their "say" text, so the amount is read out in words. */
function speakMsg(m) {
  voice.speak(m.say || m.text, { lang: m.lang, alt: m.sayAlt || m.alt, pitch: m.from === 'shop' ? 0.85 : 1 });
}

function speakPending() {
  const s = S();
  const ses = engine.session(s.settings.customerId);
  const pending = ses.messages.filter(m => m.from !== 'user' && m.spoken === false);
  if (!pending.length) return;
  if (!s.settings.muted) pending.forEach(speakMsg);
  store.quiet(() => pending.forEach(m => { m.spoken = true; }));
}

export function toggleMute() {
  store.update(s => { s.settings.muted = !s.settings.muted; });
  voice.setMuted(S().settings.muted);
  toast(S().settings.muted ? 'Lalia voice muted' : 'Lalia voice on');
}

export function clearChat() {
  voice.stopSpeaking();
  engine.clearChat(S().settings.customerId);
}
