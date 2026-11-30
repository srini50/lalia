// offercard.js — offer card and price ladder, shared by the customer chat and the
// dashboards so both sides always see the same amounts.
//
//   ₹1,150 → ₹1,092 → ₹1,075 ✓

import { rupee, clock, esc, round } from './utils.js';
import { pctOff } from './negotiation.js';

const BY_ICON = { lalia: 'stars', vendor: 'shop', supplier: 'truck', shop: 'shop' };
const BY_KEY = { lalia: 'by_lalia', vendor: 'by_vendor' };
const BY_EN = { supplier: 'Supplier', shop: 'You (shop)' };
const STATE_KEY = { accepted: 'of_accepted', superseded: 'of_superseded', declined: 'of_declined', expired: 'of_expired' };

const money = (v, unit) => (unit ? `${rupee(v)}/${unit}` : rupee(v));

/** Price ladder: original price, then every offer in order. */
export function ladderHtml(t, { supplier = false } = {}) {
  const unit = supplier ? t.lines[0]?.unit : null;
  const steps = supplier ? [] : [{ v: t.original, cls: 'orig', title: 'Original price' }];
  for (const o of t.offers) {
    const cls = { accepted: 'ok', active: 'active', declined: 'x', expired: 'x', superseded: 'past' }[o.status] || 'past';
    steps.push({ v: supplier ? o.rate : o.amount, cls, title: `${BY_EN[o.by] || (o.by === 'lalia' ? 'Lalia' : 'Vendor')} · ${o.status}`, by: o.by });
  }
  if (steps.length < 2 && !supplier) return '';
  return `<div class="ladder" aria-label="Price ladder">${steps.map((s, i) => `${i ? '<i class="bi bi-arrow-right-short lad-arrow"></i>' : ''}<span class="lad ${s.cls}${s.by ? ' by-' + s.by : ''}" title="${esc(s.title)}">${money(s.v, unit)}${s.cls === 'ok' ? ' <i class="bi bi-check-lg"></i>' : ''}</span>`).join('')}</div>`;
}

/**
 * One offer as a card. lbl(key) gives the label text in the viewer's language.
 * opts.item: "25 kg Arisi"; opts.supplier: show per-unit rates.
 */
export function offerCardHtml(t, o, { lbl, item, supplier = false, ladder = true, speak = true } = {}) {
  const unit = supplier ? t.lines[0]?.unit : null;
  const base = supplier ? t.offers[0] : null;
  const original = supplier ? base.amount : t.original;
  const save = round(original - o.amount, 2);
  const pct = pctOff(original, o.amount);
  const by = BY_KEY[o.by] ? lbl(BY_KEY[o.by]) : BY_EN[o.by] || o.by;
  const state = o.status === 'active'
    ? `<span class="of-valid"><i class="bi bi-clock"></i> ${lbl('valid_till')} ${clock(o.validUntil)}</span>`
    : `<span class="of-state">${o.status === 'accepted' ? '<i class="bi bi-check-circle-fill"></i> ' : ''}${lbl(STATE_KEY[o.status] || o.status)}</span>`;
  const priceLine = supplier
    ? `${o === base ? '' : `<s>${money(base.rate, unit)}</s>`}<strong>${money(o.rate, unit)}</strong><span class="of-total">= ${rupee(o.amount)}</span>`
    : `${save > 0 ? `<s>${rupee(original)}</s>` : ''}<strong>${rupee(o.amount)}</strong>`;
  return `
    <div class="offer st-${o.status}">
      <div class="of-top"><span class="of-by by-${o.by}"><i class="bi bi-${BY_ICON[o.by] || 'tag'}"></i> ${esc(by)}</span>${state}</div>
      ${item ? `<div class="of-item">${esc(item)}</div>` : ''}
      <div class="of-price">${priceLine}
        ${speak ? `<button type="button" class="say-btn" data-say-amount="${o.amount}" data-say-thread="${t.id}"${supplier ? ` data-say-rate="${o.rate}"` : ''} title="${esc(lbl('speak_amount'))}" aria-label="${esc(lbl('speak_amount'))}"><i class="bi bi-volume-up-fill"></i></button>` : ''}
      </div>
      ${save > 0 ? `<div class="of-save">${lbl('you_save')} <b>${rupee(save)}</b> (${pct}%)</div>` : ''}
      ${ladder ? ladderHtml(t, { supplier }) : ''}
    </div>`;
}
