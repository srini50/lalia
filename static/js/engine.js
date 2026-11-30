// engine.js — Lalia's dialog manager.
//
// Channel-agnostic: the web chat calls handleUserInput()/command() today; a
// WhatsApp Business webhook or an IVR callback would call the same functions with
// the speech-to-text transcript. Nothing is billed or added to an order without an
// explicit confirmation.

import * as store from './store.js';
import { resolveQty, findProductIds, hasAny, tokens } from './parser.js';
import { understand } from './nlu.js';
import { checkRelevance } from './relevance.js';
import { LEX } from './lexicon.js';
import { T, pname, plabel, joinList, issueText, statusText } from './i18n.js';
import { applyBest, refreshRules, priceDraft, extractPct, rulesText } from './discounts.js';
import { coPurchase, reorderDue, typicalQty } from './memory.js';
import { detectComplaint, buildComplaint } from './complaints.js';
import { substituteFor } from './catalogue.js';
import { amountSpeech } from './amounts.js';
import {
  newThread, addMsg, addOffer, activeOffer, close, distribute, limits, linesFrom, isOpen, floorRupee, SUPPLIER_TTL,
} from './negotiation.js';
import { fmtQty, rupee, uid, round } from './utils.js';

const S = () => store.get();
const lang = () => S().settings.lang;
const prod = id => S().products.find(p => p.id === id);
const cust = id => S().customers.find(c => c.id === id);
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// ── Sessions & messages ─────────────────────────────────────
export function session(cid) {
  const s = S();
  if (!s.sessions[cid]) s.sessions[cid] = { messages: [], draft: null };
  return s.sessions[cid];
}

function push(cid, msg) {
  const m = { id: uid('m'), ts: Date.now(), ...msg };
  session(cid).messages.push(m);
  return m;
}

/** Bot reply in the current language (plus a Tanglish fallback for TTS without a Tamil voice). */
function say(cid, key, params = {}, extra = {}) {
  const L = lang();
  const P = l => (typeof params === 'function' ? params(l) : params);
  const text = T(L, key, P(L));
  const alt = L === 'ta' ? T('tanglish', key, P('tanglish')) : null;
  return push(cid, { from: 'bot', kind: 'text', text, alt, lang: L, spoken: false, ...extra });
}

const btn = (key, cmd, tone = '') => ({ label: T(lang(), 'btn_' + key), cmd, tone });

function prompt(cid, key, params, actions, opts = {}) {
  return say(cid, key, params, { actions, yes: opts.yes, no: opts.no, scope: opts.scope || 'soft', lid: opts.lid, clarify: opts.clarify });
}

const activePrompts = ses => ses.messages.filter(m => m.actions && !m.done);
const activeCard = ses => [...ses.messages].reverse().find(m => m.kind === 'card' && m.active) || null;

function expire(ses, pred = () => true) {
  ses.messages.forEach(m => { if (m.actions && !m.done && pred(m)) { m.done = true; m.expired = true; } });
}

const custName = (cid, L) => { const c = cust(cid); return L === 'ta' ? c.ta : c.name; };
const lineName = (l, L) => pname(prod(l.productId), L);
const qtyText = l => fmtQty(l.qty, prod(l.productId).unit);
const estimateDuration = text => Math.max(1, Math.min(30, Math.round(text.split(/\s+/).length * 0.55)));

// ── Draft order ─────────────────────────────────────────────
function newDraft(ses) {
  ses.draft = { id: uid('d'), lines: [], suggested: [], discountAsked: false };
  return ses.draft;
}

function checkStock(l) {
  if (l.status !== 'ok') return;
  const p = prod(l.productId);
  if (p.stock <= 0) { l.status = 'oos'; return; }
  if (l.qty > p.stock) { l.partialFrom = l.qty; l.qty = round(p.stock, 3); }
}

function makeLine(it) {
  const l = {
    lid: uid('l'), status: it.status, productId: it.productId || null, candidates: it.candidates || null,
    raw: it.raw, rawQty: it.rawQty ?? null, rawUnit: it.rawUnit ?? null, qty: it.qty ?? null,
    conf: it.conf ?? 1, assumed: !!it.assumed, discountPct: 0,
  };
  checkStock(l);
  return l;
}

function addItems(cid, items, { merge }) {
  const d = session(cid).draft;
  const added = [], updated = [];
  for (const it of items) {
    if (it.status === 'ok' && merge) {
      const ex = d.lines.find(l => l.productId === it.productId && (l.status === 'ok' || l.status === 'oos'));
      if (ex) {
        if (!it.assumed) { ex.qty = it.qty; ex.assumed = false; }
        if (ex.status === 'oos') ex.status = 'ok';
        checkStock(ex);
        updated.push(ex);
        continue;
      }
    }
    const l = makeLine(it);
    d.lines.push(l);
    added.push(l);
  }
  return { added, updated };
}

const needsAnswer = l => l && (l.status === 'clarify' || l.status === 'oos' || l.status === 'unknown');

function readBack(cid, { prefix = false } = {}) {
  const ses = session(cid);
  const d = ses.draft;
  if (!d) return;
  if (!d.lines.length) {
    ses.draft = null;
    ses.messages.forEach(m => { if (m.kind === 'card' && m.active) { m.active = false; m.stamp = 'cancelled'; } });
    expire(ses, m => m.scope !== 'complaint' && m.scope !== 'counter' && m.scope !== 'pay');
    say(cid, 'empty_order');
    return;
  }
  refreshRules(d, S().products);
  ses.messages.forEach(m => { if (m.kind === 'card' && m.active) { m.active = false; m.stamp = 'updated'; } });
  expire(ses, m => m.scope === 'soft' || m.scope === 'greet' || (m.scope === 'line' && !needsAnswer(d.lines.find(l => l.lid === m.lid))));

  const priced = priceDraft(d, S().products);
  const ok = priced.lines.filter(l => l.status === 'ok');
  const unclear = d.lines.some(l => l.status !== 'ok');
  const params = L => ({
    prefix: prefix || unclear,
    list: ok.map(l => `${lineName(l, L)} ${fmtQty(l.qty, l.unit)} ${rupee(l.net)}${l.discountPct ? ` (−${l.discountPct}%)` : ''}`).join(', '),
    total: rupee(priced.total),
    assumed: joinList(ok.filter(l => l.assumed).map(l => `${lineName(l, L)} ${fmtQty(l.qty, l.unit)}`), L),
  });
  say(cid, ok.length ? 'summary' : 'summary_none', params, { kind: 'card', card: priced, active: true, editing: false });
  for (const l of d.lines) promptForLine(cid, l);
}

function refreshCard(ses) {
  const card = activeCard(ses);
  if (!card) return;
  if (!ses.draft || !ses.draft.lines.length) {
    card.active = false; card.stamp = 'cancelled'; ses.draft = null;
    return;
  }
  refreshRules(ses.draft, S().products);
  card.card = priceDraft(ses.draft, S().products);
}

function promptForLine(cid, l) {
  if (l.status === 'ok' && l.partialFrom) {
    const p = prod(l.productId);
    say(cid, 'partial', L => ({ name: pname(p, L), avail: fmtQty(l.qty, p.unit) }));
    delete l.partialFrom;
    return;
  }
  if (l.prompted || !needsAnswer(l)) return;
  l.prompted = true;
  const base = { scope: 'line', lid: l.lid };

  if (l.status === 'clarify') {
    const c = l.candidates.map(prod).filter(Boolean);
    const clarify = { lid: l.lid, candidates: c.map(p => p.id) };
    if (c.length >= 2) {
      prompt(cid, 'clarify', L => ({ a: plabel(c[0], L), b: plabel(c[1], L) }),
        [...c.slice(0, 2).map(p => ({ label: plabel(p, lang()), cmd: `clarify:${l.lid}:${p.id}`, tone: 'primary' })), btn('neither', `clarify-none:${l.lid}`)],
        { ...base, clarify, no: `clarify-none:${l.lid}` });
    } else {
      prompt(cid, 'clarify1', L => ({ a: plabel(c[0], L), raw: l.raw }),
        [btn('yes', `clarify:${l.lid}:${c[0].id}`, 'primary'), btn('no', `clarify-none:${l.lid}`)],
        { ...base, clarify, yes: `clarify:${l.lid}:${c[0].id}`, no: `clarify-none:${l.lid}` });
    }
  } else if (l.status === 'oos') {
    const p = prod(l.productId);
    const sub = substituteFor(p, S().products);
    if (sub) {
      const add = `oos-add:${l.lid}:${sub.id}`;
      prompt(cid, 'oos', L => ({ name: pname(p, L), sub: pname(sub, L), price: rupee(sub.price) }),
        [btn('add', add, 'primary'), btn('skip', `oos-skip:${l.lid}`), btn('notify', `oos-notify:${l.lid}`)],
        { ...base, yes: add, no: `oos-skip:${l.lid}` });
    } else {
      prompt(cid, 'oos_nosub', L => ({ name: pname(p, L) }),
        [btn('notify', `oos-notify:${l.lid}`, 'primary'), btn('skip', `oos-skip:${l.lid}`)],
        { ...base, yes: `oos-notify:${l.lid}`, no: `oos-skip:${l.lid}` });
    }
  } else if (l.status === 'unknown') {
    prompt(cid, 'unknown', { raw: l.raw },
      [btn('ask_shop', `unk-ask:${l.lid}`, 'primary'), btn('say_again', `unk-again:${l.lid}`), btn('remove', `unk-remove:${l.lid}`)],
      { ...base, yes: `unk-ask:${l.lid}`, no: `unk-remove:${l.lid}` });
  }
}

function reorderPrompt(cid, due, scope = 'soft') {
  const p = prod(due.pid);
  const cmd = `reorder:${p.id}:${due.qty}`;
  prompt(cid, 'reorder', L => ({ days: due.days, name: pname(p, L), qty: fmtQty(due.qty, p.unit) }),
    [btn('yes_reorder', cmd, 'primary'), btn('no_thanks', 'sug-no')], { yes: cmd, no: 'sug-no', scope });
}

/** Memory: co-purchase first, otherwise a reorder reminder. Prompts only, at most one per order. */
function maybeSuggest(cid) {
  const s = S();
  const d = session(cid).draft;
  if (!d || d.offered || d.lines.some(l => l.status !== 'ok')) return;
  d.offered = true;
  const inDraft = d.lines.map(l => l.productId);
  const exclude = new Set([...inDraft, ...d.suggested]);
  const co = coPurchase(s, cid, inDraft, exclude);
  if (co) {
    d.suggested.push(...co.items);
    const cmd = `sug-add:${co.items.join(',')}`;
    prompt(cid, 'cosuggest', L => ({ items: joinList(co.items.map(id => pname(prod(id), L)), L), base: pname(prod(co.base), L) }),
      [btn('yes_add', cmd, 'primary'), btn('no_thanks', 'sug-no')], { yes: cmd, no: 'sug-no' });
    return;
  }
  const due = reorderDue(s, cid).find(r => !exclude.has(r.pid) && (prod(r.pid)?.stock ?? 0) > 0);
  if (due) { d.suggested.push(due.pid); reorderPrompt(cid, due); }
}

function ensureDraft(ses) { return ses.draft || newDraft(ses); }

function addProductLine(cid, pid, qty) {
  const ses = session(cid);
  ensureDraft(ses);
  return addItems(cid, [{ status: 'ok', productId: pid, qty, raw: prod(pid).synonyms[0], conf: 1 }], { merge: true });
}

// ── Understanding a customer message ────────────────────────
function respond(cid, text) {
  const s = S();
  const ses = session(cid);
  const products = s.products;

  const det = detectComplaint(text, products);
  if (det) return doComplaint(cid, text, det);

  // "Cash" / "GPay" / "kadan-la ezhudhunga" answers the open payment question.
  const payQ = [...activePrompts(ses)].reverse().find(m => m.pay);
  const method = payQ && payMethod(text);
  if (method) { payQ.done = true; payQ.chosen = `pay:${payQ.pay}:${method}`; return pay(cid, payQ.pay, method); }

  const parsed = understand(text, products);

  // Only grocery orders reach the draft: refuse what a grocery shop never sells,
  // and answer messages that are not orders at all.
  const rel = checkRelevance(text, parsed);
  parsed.items = rel.items;
  if (rel.offTopic) return say(cid, 'off_topic');
  if (rel.blocked.length) {
    const params = L => ({
      list: joinList([...new Set(rel.blocked.map(b => b.term))], L),
      what: joinList([...new Set(rel.blocked.map(b => T(L, 'cat_' + b.category)))], L),
    });
    if (!rel.items.length) return say(cid, 'not_relevant', params);
    say(cid, 'not_relevant_some', params);
  }

  // Answering a clarifying question by naming one of the options ("paal").
  const clarifies = activePrompts(ses).filter(m => m.clarify).reverse();
  if (clarifies.length) {
    const ids = findProductIds(text, products);
    for (const clar of clarifies) {
      const hit = clar.clarify.candidates.find(id => ids.includes(id));
      if (hit) { clar.done = true; clar.chosen = `clarify:${clar.clarify.lid}:${hit}`; return runCommand(cid, clar.chosen); }
    }
  }

  if (hasAny(text, LEX.DISCOUNT) || extractPct(text) != null) return doDiscount(cid, text, parsed);

  const yes = hasAny(text, LEX.CONFIRM);
  const no = hasAny(text, LEX.CANCEL);
  const items = parsed.items;

  if (!items.length && (yes || no)) {
    // "seri" / "venam" answers the most recent open question: a yes/no prompt or the order card.
    const msgs = ses.messages;
    let target = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.kind === 'card' && m.active) { target = m; break; }
      if (m.actions && !m.done && (yes ? m.yes : m.no)) { target = m; break; }
    }
    if (target && target.kind !== 'card') {
      const cmd = yes ? target.yes : target.no;
      target.done = true; target.chosen = cmd;
      return runCommand(cid, cmd);
    }
    if (ses.draft) return runCommand(cid, yes ? 'confirm' : 'cancel');
    return say(cid, yes ? 'no_order' : 'ok');
  }
  if (items.length && ses.draft) return no ? removeItems(cid, items) : correction(cid, items);
  if (items.length && no) return say(cid, 'ok');
  if (items.length) return startOrder(cid, items);
  return say(cid, 'nothing');
}

function startOrder(cid, items) {
  newDraft(session(cid));
  addItems(cid, items, { merge: false });
  readBack(cid);
  maybeSuggest(cid);
}

function correction(cid, items) {
  const res = addItems(cid, items, { merge: true });
  if (res.updated.length) say(cid, 'updated', L => ({ list: res.updated.map(l => `${lineName(l, L)} ${qtyText(l)}`).join(', ') }));
  readBack(cid);
  if (res.added.length) maybeSuggest(cid);
}

function removeItems(cid, items) {
  const d = session(cid).draft;
  const ids = new Set(items.filter(i => i.productId).map(i => i.productId));
  const raws = new Set(items.filter(i => i.status === 'unknown').map(i => i.raw));
  const gone = d.lines.filter(l => ids.has(l.productId) || raws.has(l.raw) || (l.candidates || []).some(c => ids.has(c)));
  if (!gone.length) { say(cid, 'ok'); return; }
  d.lines = d.lines.filter(l => !gone.includes(l));
  say(cid, 'removed', L => ({ list: joinList(gone.map(l => (l.productId ? lineName(l, L) : l.raw)), L) }));
  readBack(cid);
}

// ── Discounts ───────────────────────────────────────────────
function allRulesHint(L) {
  return S().products.filter(p => p.discountRules.length).slice(0, 2).map(p => rulesText(p, pname(p, L))).join('; ');
}

// Every discount request opens a negotiation thread (see negotiation.js). Lalia offers
// the bulk rule, then goes as far as the product's auto-approve limit; anything beyond
// that goes to the vendor. Offers appear as cards in the chat and are read aloud.
const thr = id => S().threads.find(t => t.id === id);

function threadItem(t, L) {
  if (t.lines.length === 1) { const l = t.lines[0]; return `${fmtQty(l.qty, l.unit)} ${pname(prod(l.productId), L)}`; }
  return T(L, 'n_items', { n: t.lines.length });
}
const threadSpeech = (t, amount, L) => amountSpeech(L, { amount, items: t.lines, products: S().products });

/** Net price of the thread's products as the draft stands now. */
function draftNet(d, t) {
  const ids = new Set(t.lines.map(l => l.productId));
  return round(priceDraft(d, S().products).lines.filter(l => l.status === 'ok' && ids.has(l.productId)).reduce((a, l) => a + l.net, 0));
}

function eligibleLines(d) {
  const ok = d.lines.filter(l => l.status === 'ok');
  const el = ok.filter(l => { const p = prod(l.productId); return p.discountRules.length || p.maxDiscount; });
  return el.length ? el : ok;
}

/** The open thread for this draft, created on the first discount request. */
function threadFor(cid, d) {
  const s = S();
  const lines = linesFrom(eligibleLines(d), s.products);
  const original = round(lines.reduce((a, l) => a + l.gross, 0));
  let t = s.threads.find(x => x.kind === 'customer' && x.customerId === cid && x.draftId === d.id && isOpen(x));
  if (!t) return newThread(s, { customerId: cid, draftId: d.id, lines, original });
  const key = ls => JSON.stringify(ls.map(l => [l.productId, l.qty]));
  if (key(t.lines) !== key(lines) && !t.offers.some(o => o.by === 'vendor')) {
    // The customer changed the order: earlier offers no longer apply.
    t.offers.forEach(o => { if (o.status === 'active') o.status = 'superseded'; });
    Object.assign(t, { lines, original });
    closeOfferMsgs(cid, t.id);
  }
  return t;
}

/** Copy the customer's latest chat message into the thread (once). */
function logCustomer(cid, t) {
  const m = [...session(cid).messages].reverse().find(x => x.from === 'user');
  if (!m || t.messages.some(x => x.chatMsgId === m.id)) return;
  addMsg(t, { from: 'customer', kind: m.kind === 'voice' ? 'voice' : 'tap', text: m.transcript || m.text, via: m.via, chatMsgId: m.id });
}

function closeOfferMsgs(cid, tid, accepted = null) {
  session(cid).messages.forEach(m => {
    if (m.kind === 'offer' && m.threadId === tid && !m.done) { m.done = true; if (m.offerId !== accepted) m.expired = true; }
  });
}

/** Offer card in the customer's chat, spoken with the amount in words. */
function postOffer(t, offer, key, extra = {}) {
  const cid = t.customerId;
  closeOfferMsgs(cid, t.id);
  const L = lang();
  const params = l => ({ item: threadItem(t, l), from: rupee(t.original), to: rupee(offer.amount), pct: offer.pct });
  const sayKey = offer.by === 'vendor' ? 'offer_vendor_say' : 'offer_say';
  const sayP = l => ({ speech: threadSpeech(t, offer.amount, l) });
  const accept = `offer-accept:${t.id}:${offer.id}`, decline = `offer-decline:${t.id}:${offer.id}`;
  return push(cid, {
    from: offer.by === 'vendor' ? 'shop' : 'bot', kind: 'offer', threadId: t.id, offerId: offer.id,
    text: T(L, key, params(L)), alt: L === 'ta' ? T('tanglish', key, params('tanglish')) : null,
    say: T(L, sayKey, sayP(L)), sayAlt: L === 'ta' ? T('tanglish', sayKey, sayP('tanglish')) : null,
    lang: L, spoken: false, scope: 'offer', yes: accept, no: decline,
    actions: [btn('accept', accept, 'primary'), btn('counter', `offer-counter:${t.id}`), btn('decline', decline)],
    ...extra,
  });
}

function laliaOffer(t, amount, reason) {
  const offer = addOffer(t, { by: 'lalia', amount, reason });
  t.status = 'Countered';
  const m = postOffer(t, offer, reason === 'bulk' ? 'offer_lalia' : 'offer_auto');
  addMsg(t, { from: 'lalia', kind: 'offer', offerId: offer.id, text: m.text, lang: m.lang });
  return offer;
}

/** Beyond Lalia's limits: the vendor decides (badge + sound on the dashboard). */
function escalate(cid, t, reason) {
  Object.assign(t, { status: 'Open', unread: (t.unread || 0) + 1, waitingSince: t.waitingSince || Date.now(), escalated: true });
  addMsg(t, { from: 'lalia', kind: 'event', text: reason });
  say(cid, 'disc_asked');
}

/** The customer wants a better price. Lalia never goes below her auto limit or the minimum price. */
function negotiateMore(cid, t, requestedPct) {
  const d = session(cid).draft;
  const lim = limits(t, S().products);
  const current = activeOffer(t)?.amount ?? (d ? draftNet(d, t) : t.original);
  if (requestedPct != null) {
    const want = floorRupee(t.original * (1 - requestedPct / 100));
    t.requested = { pct: requestedPct, amount: want };
    if (want >= current) return say(cid, 'offer_already', { to: rupee(current) });
    if (want >= lim.auto) return laliaOffer(t, want, 'auto');
    return escalate(cid, t, `Asked ${rupee(want)} (${requestedPct}% off), beyond Lalia's limit of ${rupee(lim.auto)}. Sent to the shop owner.`);
  }
  if (lim.auto < current) return laliaOffer(t, lim.auto, 'auto');
  return escalate(cid, t, `Asked for less than ${rupee(current)}. Lalia's limit reached, sent to the shop owner.`);
}

function doDiscount(cid, text, parsed) {
  const ses = session(cid);
  const fresh = parsed.items.length > 0;
  if (fresh) { ensureDraft(ses); addItems(cid, parsed.items, { merge: true }); }
  const d = ses.draft;
  const ok = d ? d.lines.filter(l => l.status === 'ok') : [];
  if (!ok.length) {
    if (d && d.lines.length) readBack(cid);
    say(cid, 'disc_noitems', L => ({ rules: allRulesHint(L) }));
    return;
  }
  const requested = extractPct(text);
  const more = hasAny(text, LEX.MORE);
  const t = threadFor(cid, d);
  logCustomer(cid, t);
  const before = activeOffer(t);
  const applied = applyBest(d, S().products);
  if (applied.length || fresh) readBack(cid);
  const net = draftNet(d, t);

  if (net < (before ? before.amount : t.original)) {
    const offer = laliaOffer(t, net, 'bulk');
    if (requested != null && requested > offer.pct) negotiateMore(cid, t, requested);
    return;
  }
  if (before || requested != null || more) return negotiateMore(cid, t, requested);
  const withRules = ok.map(l => prod(l.productId)).filter(p => p.discountRules.length);
  const ask = `disc-ask:${t.id}`;
  prompt(cid, 'disc_none', L => ({ rules: withRules.map(p => rulesText(p, pname(p, L))).join('; ') }),
    [btn('ask_shop', ask, 'primary'), btn('fine', 'disc-fine')], { yes: ask, no: 'disc-fine' });
}

/** Accepting an offer puts exactly those items in the order at the agreed price. */
function acceptOffer(cid, tid, oid) {
  const t = thr(tid);
  const o = t?.offers.find(x => x.id === oid);
  if (!t || !o) return say(cid, 'ok');
  if (o.status === 'active' && Date.now() > o.validUntil) {
    o.status = 'expired';
    if (t.status === 'Countered' && !activeOffer(t)) close(t, 'Expired', 'time');
  }
  if (o.status !== 'active') { closeOfferMsgs(cid, t.id); return say(cid, o.status === 'expired' ? 'offer_expired' : 'offer_gone'); }
  logCustomer(cid, t);
  o.status = 'accepted';
  close(t, 'Accepted', 'customer');
  t.final = o.amount;
  addMsg(t, { from: 'system', kind: 'event', text: `Customer accepted ${rupee(o.amount)}` });
  closeOfferMsgs(cid, t.id, o.id);

  const ses = session(cid);
  const d = ensureDraft(ses);
  t.draftId = d.id;
  const nets = distribute(t.lines, o.amount);
  for (const tl of t.lines) {
    let l = d.lines.find(x => x.status === 'ok' && x.productId === tl.productId);
    if (!l) { l = makeLine({ status: 'ok', productId: tl.productId, qty: tl.qty, raw: prod(tl.productId).synonyms[0], conf: 1 }); d.lines.push(l); }
    Object.assign(l, { qty: tl.qty, assumed: false, offerNet: nets[tl.productId], offerQty: tl.qty, threadId: t.id });
  }
  say(cid, 'offer_accepted', L => ({ item: threadItem(t, L), amount: rupee(o.amount) }));
  // The "yes" to the offer is the confirmation for those items. If the order has other
  // items too, read it back and ask again.
  const ids = new Set(t.lines.map(l => l.productId));
  if (d.lines.every(l => ids.has(l.productId))) return confirmOrder(cid);
  readBack(cid);
}

function shopSay(cid, key, params = {}) {
  const L = lang();
  const P = l => (typeof params === 'function' ? params(l) : params);
  return push(cid, { from: 'shop', kind: 'voice', text: T(L, key, P(L)), alt: L === 'ta' ? T('tanglish', key, P('tanglish')) : null, lang: L, spoken: false });
}

// ── Complaints ──────────────────────────────────────────────
function doComplaint(cid, text, det) {
  const s = S();
  s.seq.complaint++;
  const c = buildComplaint(s, cid, text, det, 'CP-' + s.seq.complaint);
  s.complaints.push(c);
  const issues = L => cap(det.issues.map(i => issueText(L, i.issue_type, joinList(i.productIds.map(id => pname(prod(id), L)), L))).join(L === 'en' ? '; ' : ', '));
  prompt(cid, 'complaint', L => ({ name: custName(cid, L), issues: issues(L) }),
    [btn('replace', `cmp:${c.id}:replace`, 'primary'), btn('refund', `cmp:${c.id}:refund`), btn('talk', `cmp:${c.id}:talk`)],
    { scope: 'complaint' });
}

// ── Commands (buttons, or yes/no by voice) ──────────────────
function runCommand(cid, cmd) {
  const s = S();
  const ses = session(cid);
  const d = ses.draft;
  const [op, a, b] = cmd.split(':');
  const line = d && a ? d.lines.find(l => l.lid === a) : null;
  const drop = l => { d.lines = d.lines.filter(x => x !== l); };

  switch (op) {
    case 'confirm': return confirmOrder(cid);
    case 'cancel': {
      if (!d) return say(cid, 'no_order');
      ses.draft = null;
      ses.messages.forEach(m => { if (m.kind === 'card' && m.active) { m.active = false; m.stamp = 'cancelled'; } });
      expire(ses, m => m.scope !== 'complaint' && m.scope !== 'pay');
      s.threads.forEach(t => {
        if (t.kind === 'customer' && t.customerId === cid && t.draftId === d.id && isOpen(t)) {
          close(t, 'Expired', 'customer');
          addMsg(t, { from: 'system', kind: 'event', text: 'Order cancelled by the customer' });
        }
      });
      return say(cid, 'cancelled');
    }
    case 'edit': {
      const card = activeCard(ses);
      if (card) card.editing = true;
      return say(cid, 'edit_help');
    }
    case 'edit-done': return readBack(cid);
    case 'step': {
      if (!line || line.status !== 'ok') return;
      const p = prod(line.productId);
      const step = p.unit === 'kg' && line.qty <= 1 && p.step >= 0.25 ? 0.25 : p.step;
      line.qty = round(line.qty + Number(b) * step, 3);
      line.assumed = false;
      if (line.qty <= 0) drop(line);
      else if (line.qty > p.stock) line.qty = p.stock;
      return refreshCard(ses);
    }
    case 'rm': if (line) drop(line); return refreshCard(ses);

    case 'clarify': {
      if (!line) return say(cid, 'ok');
      const p = prod(b);
      const q = resolveQty(line.rawQty, line.rawUnit, p);
      Object.assign(line, { productId: p.id, status: 'ok', conf: 1, candidates: null, qty: q.qty, assumed: !!q.assumed, prompted: false });
      checkStock(line);
      readBack(cid);
      return maybeSuggest(cid);
    }
    case 'clarify-none':
    case 'unk-again': {
      if (!line) return say(cid, 'ok');
      drop(line);
      say(cid, 'repeat_part', { raw: line.raw });
      return refreshCard(ses);
    }
    case 'oos-add': {
      if (!line) return say(cid, 'ok');
      Object.assign(line, { productId: b, status: 'ok', prompted: false, raw: line.raw });
      checkStock(line);
      readBack(cid);
      return maybeSuggest(cid);
    }
    case 'oos-skip':
    case 'unk-remove':
      if (line) drop(line);
      return readBack(cid);
    case 'oos-notify': {
      if (!line) return say(cid, 'ok');
      s.seq.notify++;
      s.notifyList.push({ id: 'NT-' + s.seq.notify, kind: 'restock', productId: line.productId, customerId: cid, qty: line.qty, status: 'waiting', ts: Date.now() });
      drop(line);
      say(cid, 'notify_set', L => ({ name: pname(prod(line.productId), L) }));
      return readBack(cid);
    }
    case 'unk-ask': {
      if (!line) return say(cid, 'ok');
      s.seq.notify++;
      s.notifyList.push({ id: 'NT-' + s.seq.notify, kind: 'enquiry', text: line.raw, qty: line.rawQty, unit: line.rawUnit, customerId: cid, status: 'waiting', ts: Date.now() });
      drop(line);
      say(cid, 'asked_shop_item', { raw: line.raw });
      return d.lines.length ? readBack(cid) : refreshCard(ses);
    }
    case 'sug-add': {
      const ids = a.split(',').filter(id => prod(id));
      ids.forEach(id => addProductLine(cid, id, typicalQty(s, cid, id)));
      say(cid, 'added', L => ({ list: joinList(ids.map(id => pname(prod(id), L)), L) }));
      return readBack(cid);
    }
    case 'reorder':
    case 'restock-add': {
      if (!prod(a)) return say(cid, 'ok');
      const qty = b ? Number(b) : typicalQty(s, cid, a);
      addProductLine(cid, a, qty);
      readBack(cid);
      return maybeSuggest(cid);
    }
    case 'sug-no':
    case 'disc-fine':
      return say(cid, 'ok');
    case 'disc-ask': {
      const t = thr(a) || (d && d.lines.some(l => l.status === 'ok') ? threadFor(cid, d) : null);
      if (!t) return say(cid, 'no_order');
      logCustomer(cid, t);
      return escalate(cid, t, 'Customer asked the shop for a discount (no bulk rule applies).');
    }
    case 'offer-accept': return acceptOffer(cid, a, b);
    case 'offer-counter': {
      const t = thr(a);
      if (!t || t.status === 'Accepted') return say(cid, 'ok');
      logCustomer(cid, t);
      if (!isOpen(t)) Object.assign(t, { status: 'Open', closedTs: null });
      return negotiateMore(cid, t, null);
    }
    case 'offer-decline': {
      const t = thr(a);
      const o = t?.offers.find(x => x.id === b);
      if (!t || !o) return say(cid, 'ok');
      logCustomer(cid, t);
      if (o.status === 'active') o.status = 'declined';
      close(t, 'Rejected', 'customer');
      addMsg(t, { from: 'system', kind: 'event', text: `Customer declined ${rupee(o.amount)}` });
      closeOfferMsgs(cid, t.id);
      return say(cid, 'counter_declined');
    }
    case 'pay': return pay(cid, a, b);
    case 'cmp': {
      const c = s.complaints.find(x => x.id === a);
      if (c) c.requested = { replace: 'Replace', refund: 'Refund', talk: 'Call back' }[b];
      return say(cid, `complaint_${b}`);
    }
    default: return say(cid, 'ok');
  }
}

function confirmOrder(cid) {
  const s = S();
  const ses = session(cid);
  const d = ses.draft;
  if (!d) return say(cid, 'no_order');
  if (d.lines.some(l => l.status === 'clarify')) return say(cid, 'resolve_first');
  d.lines.forEach(l => { if (l.status === 'ok') { const p = prod(l.productId); if (l.qty > p.stock) l.qty = p.stock; } });
  d.lines = d.lines.filter(l => l.status !== 'ok' || l.qty > 0);
  refreshRules(d, s.products);
  const priced = priceDraft(d, s.products);
  const ok = priced.lines.filter(l => l.status === 'ok');
  if (!ok.length) return say(cid, 'empty_order');

  s.seq.order++;
  const id = 'VM-' + s.seq.order;
  const now = Date.now();
  const order = {
    id, customerId: cid,
    items: ok.map(l => {
      const p = prod(l.productId);
      return { productId: p.id, name: p.name, ta: p.ta, raw: l.raw, qty: l.qty, unit: p.unit, price: p.price, discountPct: l.discountPct || 0, gross: l.gross, disc: l.disc, net: l.net };
    }),
    subtotal: priced.subtotal, discount: priced.discount, total: priced.total,
    status: 'New', ts: now, channel: 'voice', history: [{ status: 'New', ts: now }],
  };
  s.orders.push(order);
  for (const it of order.items) { const p = prod(it.productId); p.stock = Math.max(0, round(p.stock - it.qty, 3)); }

  // Negotiations on this draft: link the accepted one to the order, close the rest.
  for (const t of s.threads) {
    if (t.kind !== 'customer' || t.customerId !== cid || t.draftId !== d.id || t.orderId) continue;
    const ids = new Set(t.lines.map(l => l.productId));
    const net = round(order.items.filter(i => ids.has(i.productId)).reduce((a, i) => a + i.net, 0));
    const a = activeOffer(t);
    if (isOpen(t) && a && Math.abs(net - a.amount) < 1) {
      // Confirming the order at the offered price is accepting the offer.
      a.status = 'accepted';
      close(t, 'Accepted', 'customer');
      t.final = a.amount;
    } else if (isOpen(t)) {
      close(t, 'Expired', 'order');
      addMsg(t, { from: 'system', kind: 'event', text: `Order ${id} confirmed before a reply` });
    }
    if (t.status === 'Accepted') {
      t.orderId = id;
      order.negotiation = { threadId: t.id, original: t.original, amount: t.final };
      addMsg(t, { from: 'system', kind: 'event', text: `Added to order ${id} at ${rupee(net)}` });
    }
    closeOfferMsgs(cid, t.id);
  }

  ses.messages.forEach(m => { if (m.kind === 'card' && m.active) { m.active = false; m.stamp = 'confirmed'; m.orderId = id; } });
  expire(ses, m => m.scope !== 'complaint' && m.scope !== 'pay');
  ses.draft = null;
  say(cid, 'confirmed', { id, total: rupee(order.total) });
  // How will they pay? Nothing goes on credit without an explicit choice.
  prompt(cid, 'pay_ask', { total: rupee(order.total) },
    [btn('cash', `pay:${id}:cash`, 'primary'), btn('upi', `pay:${id}:upi`), btn('kadan', `pay:${id}:credit`)],
    { scope: 'pay' }).pay = id;
}

const PAY_WORDS = {
  cash: ['cash', 'kaasu', 'rokkam', 'panam', 'பணம்', 'காசு', 'ரொக்கம்'],
  upi: ['upi', 'gpay', 'phonepe', 'paytm', 'online', 'scan', 'qr'],
  credit: ['kadan', 'kadana', 'credit', 'account', 'baaki', 'baki', 'கடன்'],
};
const payMethod = text => { const t = tokens(text); return Object.keys(PAY_WORDS).find(k => PAY_WORDS[k].some(w => t.includes(w))) || null; };

function pay(cid, orderId, method) {
  const s = S();
  const o = s.orders.find(x => x.id === orderId);
  if (!o) return say(cid, 'ok');
  o.payment = { method, ts: Date.now() };
  if (method === 'credit') {
    const due = Date.now() + 15 * 86400000;
    const m = [...session(cid).messages].reverse().find(x => x.from === 'user');
    s.seq.ledger = (s.seq.ledger || 0) + 1;
    s.ledger.push({ id: 'LG-' + s.seq.ledger, party: 'customer', partyId: cid, type: 'sale', amount: o.total, ts: Date.now(), due, ref: o.id, note: `Kadan · ${o.id}`,
      proof: m ? { text: m.transcript || m.text, via: m.via || (m.kind === 'tap' ? 'tap' : 'text') } : null });
    o.payment.due = due;
  }
  say(cid, `paid_${method}`, L => ({ id: o.id, total: rupee(o.total), due: new Date(o.payment.due || Date.now()).toLocaleDateString(L === 'ta' ? 'ta-IN' : 'en-IN', { day: 'numeric', month: 'short' }) }), { billDoc: o.id });
}

// ── Public API: customer side ───────────────────────────────
export function handleUserInput(cid, text, meta = {}) {
  text = String(text || '').trim();
  if (!text) return null;
  let id = null;
  store.update(() => {
    const m = push(cid, {
      from: 'user', kind: 'voice', transcript: text, via: meta.via || 'text', duration: meta.duration || estimateDuration(text),
      stt: meta.provider || null, confidence: meta.confidence ?? null, unclear: meta.unclear?.length ? meta.unclear : null,
    });
    id = m.id;
    respond(cid, text);
    // Noisy audio: keep what was understood, ask again only for the unclear words.
    for (const part of (meta.unclear || []).slice(0, 2)) say(cid, 'repeat_part', { raw: part.replace(/[.,!?]+$/, '') });
  });
  return id;
}

export function command(cid, cmd, msgId) {
  store.update(() => {
    const ses = session(cid);
    const msg = msgId ? ses.messages.find(m => m.id === msgId) : null;
    if (msg && msg.kind === 'card') {
      if (!msg.active) return;
      if (cmd === 'confirm' || cmd === 'cancel') push(cid, { from: 'user', kind: 'tap', text: T(lang(), cmd === 'confirm' ? 'btn_confirm' : 'btn_cancel') });
    } else if (msg && msg.actions) {
      if (msg.done) return;
      msg.done = true;
      msg.chosen = cmd;
      const a = msg.actions.find(x => x.cmd === cmd);
      if (a) push(cid, { from: 'user', kind: 'tap', text: a.label });
    }
    runCommand(cid, cmd);
  });
}

export function ensureGreeting(cid) {
  if (session(cid).messages.length) return;
  store.update(() => {
    say(cid, 'greet', L => ({ name: custName(cid, L) }));
    const due = reorderDue(S(), cid).find(r => (prod(r.pid)?.stock ?? 0) > 0);
    if (due) reorderPrompt(cid, due, 'greet');
  });
}

export function clearChat(cid) {
  store.update(s => { s.sessions[cid] = { messages: [], draft: null }; });
  ensureGreeting(cid);
}

// ── Public API: shopkeeper side ─────────────────────────────
/**
 * Vendor's counter-offer (typed or spoken, already confirmed by the vendor).
 * Goes to the customer's chat as a voice + text offer card. Returns the thread message id.
 */
export function vendorOffer(tid, amount, { note = '', voice = false } = {}) {
  let id = null;
  store.update(s => {
    const t = s.threads.find(x => x.id === tid);
    if (!t || t.kind !== 'customer' || t.status === 'Accepted') return;
    const offer = addOffer(t, { by: 'vendor', amount: round(amount, 2), note, reason: 'counter' });
    Object.assign(t, { status: 'Countered', unread: 0, waitingSince: null, closedTs: null, escalated: false });
    const m = postOffer(t, offer, 'offer_vendor', { quote: note || null });
    id = addMsg(t, { from: 'vendor', kind: voice ? 'voice' : 'offer', offerId: offer.id, text: note, lang: m.lang }).id;
  });
  return id;
}

/** "Accept request": offer exactly what the customer asked for. */
export function vendorAcceptRequest(tid) {
  const t = thr(tid);
  if (!t?.requested?.amount) return null;
  return vendorOffer(tid, t.requested.amount, { note: '' });
}

export function vendorReject(tid) {
  store.update(() => {
    const t = thr(tid);
    if (!t || t.kind !== 'customer' || !isOpen(t)) return;
    const standing = activeOffer(t);
    addMsg(t, { from: 'vendor', kind: 'text', text: 'No further discount.' });
    if (standing) {
      // The request for more is rejected; the offer already on the table still stands.
      Object.assign(t, { status: 'Countered', unread: 0, waitingSince: null, escalated: false, requested: null });
      addMsg(t, { from: 'system', kind: 'event', text: `Request rejected. The ${rupee(standing.amount)} offer still stands.` });
      shopSay(t.customerId, 'counter_reject_stand', { to: rupee(standing.amount) });
      return;
    }
    close(t, 'Rejected', 'vendor');
    closeOfferMsgs(t.customerId, t.id);
    shopSay(t.customerId, 'counter_reject');
  });
}

export function vendorCall(tid) {
  store.update(() => {
    const t = thr(tid);
    if (!t) return;
    t.unread = 0;
    addMsg(t, { from: t.kind === 'supplier' ? 'shop' : 'vendor', kind: 'event', text: `📞 Called the ${t.kind === 'supplier' ? 'supplier' : 'customer'}` });
  });
}

export function markRead(tid) {
  const t = thr(tid);
  if (t && t.unread) store.update(() => { t.unread = 0; });
}

// ── Supplier negotiations (shop ↔ wholesaler) ───────────────
export function supplierOffer(tid, rate, { by = 'shop', note = '', voice = false } = {}) {
  let id = null;
  store.update(() => {
    const t = thr(tid);
    if (!t || t.kind !== 'supplier' || t.status === 'Accepted') return;
    const qty = t.lines[0].qty;
    const offer = addOffer(t, { by, amount: round(rate * qty, 2), rate, note, ttl: SUPPLIER_TTL });
    const theirs = by === 'supplier';
    Object.assign(t, { status: theirs ? 'Countered' : 'Open', unread: theirs ? 1 : 0, waitingSince: theirs ? Date.now() : null, closedTs: null });
    id = addMsg(t, { from: by, kind: voice ? 'voice' : 'offer', offerId: offer.id, text: note }).id;
  });
  return id;
}

/** Accepting the supplier's rate updates the catalogue cost price and the expected stock. */
export function supplierAccept(tid) {
  store.update(s => {
    const t = thr(tid);
    const o = t && activeOffer(t);
    if (!t || t.kind !== 'supplier' || !o) return;
    o.status = 'accepted';
    close(t, 'Accepted', 'shop');
    Object.assign(t, { final: o.amount, finalRate: o.rate });
    const l = t.lines[0];
    const p = s.products.find(x => x.id === l.productId);
    if (p) Object.assign(p, { cost: o.rate, incoming: round((p.incoming || 0) + l.qty, 3), incomingDate: t.delivery || null, incomingFrom: t.id });
    addMsg(t, { from: 'system', kind: 'event', text: `Agreed ${rupee(o.rate)}/${l.unit} (${rupee(o.amount)}). Cost price updated; ${fmtQty(l.qty, l.unit)} expected${t.delivery ? ' on ' + t.delivery : ''}.` });
  });
}

export function supplierReject(tid) {
  store.update(() => {
    const t = thr(tid);
    if (!t || t.kind !== 'supplier' || !isOpen(t)) return;
    close(t, 'Rejected', 'shop');
    addMsg(t, { from: 'shop', kind: 'text', text: 'Not taking this quote.' });
  });
}

export function newSupplierThread({ supplierId, supplierName, productId, qty, rate, delivery, note = '', voice = false }) {
  let tid = null;
  store.update(s => {
    let sup = s.suppliers.find(x => x.id === supplierId);
    if (!sup && supplierName) {
      sup = { id: supplierName.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now().toString(36).slice(-3), name: supplierName, place: '', phone: '', avatar: '🚚', items: [productId] };
      s.suppliers.push(sup);
    }
    const p = s.products.find(x => x.id === productId);
    if (!sup || !p) return;
    const lines = [{ productId, name: p.name, qty, unit: p.unit, price: p.price, gross: round(qty * p.price) }];
    const t = newThread(s, { kind: 'supplier', supplierId: sup.id, lines, original: round(rate * qty, 2), delivery: delivery || null });
    tid = t.id;
  });
  if (tid) supplierOffer(tid, rate, { by: 'supplier', note, voice });
  return tid;
}

/** Move stock agreed with a supplier into the shop (restock notifications fire as usual). */
export function receiveStock(pid) {
  const p = prod(pid);
  if (!p || !p.incoming) return;
  updateProduct(pid, { stock: round(p.stock + p.incoming, 3), incoming: 0, incomingDate: null });
}

/** Expire offers past their "valid until" time. Called on a timer and at start. */
export function tick(now = Date.now()) {
  const s = S();
  if (!s.threads.some(t => t.offers.some(o => o.status === 'active' && o.validUntil < now))) return;
  store.update(() => {
    for (const t of s.threads) {
      let hit = false;
      t.offers.forEach(o => { if (o.status === 'active' && o.validUntil < now) { o.status = 'expired'; hit = true; } });
      if (!hit) continue;
      if (t.kind === 'customer') closeOfferMsgs(t.customerId, t.id);
      if (t.status === 'Countered' && !activeOffer(t)) {
        close(t, 'Expired', 'time');
        addMsg(t, { from: 'system', kind: 'event', text: 'Offer expired without a reply' });
      }
    }
  });
}

export function setOrderStatus(orderId, status) {
  store.update(s => {
    const o = s.orders.find(x => x.id === orderId);
    if (!o || o.status === status) return;
    o.status = status;
    o.history.push({ status, ts: Date.now() });
    say(o.customerId, 'status', L => ({ id: o.id, status: statusText(L, status) }));
  });
}

const CMP_STATUS = {
  en: { Open: 'Open', Replaced: 'replacement sent', Refunded: 'refund done', Closed: 'closed' },
  tanglish: { Open: 'Open', Replaced: 'replacement anuppitom', Refunded: 'refund pannitom', Closed: 'mudinjadhu' },
  ta: { Open: 'திறந்துள்ளது', Replaced: 'மாற்றுப் பொருள் அனுப்பப்பட்டது', Refunded: 'பணம் திருப்பப்பட்டது', Closed: 'முடிக்கப்பட்டது' },
};

export function setComplaintStatus(id, status) {
  store.update(s => {
    const c = s.complaints.find(x => x.id === id);
    if (!c || c.status === status) return;
    c.status = status;
    c.updatedTs = Date.now();
    if (status !== 'Open') say(c.customerId, 'complaint_update', L => ({ id: c.id, status: (CMP_STATUS[L] || CMP_STATUS.en)[status] }));
  });
}

/** Edit a product; restocking from 0 tells everyone on the notify list. */
export function updateProduct(id, patch) {
  store.update(s => {
    const p = s.products.find(x => x.id === id);
    if (!p) return;
    const wasOut = p.stock <= 0;
    Object.assign(p, patch);
    if (wasOut && p.stock > 0) {
      for (const n of s.notifyList) {
        if (n.kind !== 'restock' || n.productId !== id || n.status !== 'waiting') continue;
        n.status = 'notified';
        n.notifiedTs = Date.now();
        const cmd = `restock-add:${id}`;
        prompt(n.customerId, 'back_in_stock', L => ({ name: pname(p, L) }),
          [btn('yes_add', cmd, 'primary'), btn('no_thanks', 'sug-no')], { yes: cmd, no: 'sug-no', scope: 'restock' });
      }
    }
  });
}

export function resolveNotify(id) {
  store.update(s => { const n = s.notifyList.find(x => x.id === id); if (n) { n.status = 'done'; n.doneTs = Date.now(); } });
}
