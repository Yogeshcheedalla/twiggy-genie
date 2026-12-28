/* The chat's structured pieces: a row per restaurant and a row per dish.
 *
 * The answer used to be one bubble of the model's prose, so a list of restaurants
 * arrived as whatever the model felt like writing: a pipe table, a run of names
 * with no prices, or - on the live app - the tool payload itself. These build the
 * rows from the tool result instead, in the same visual language the side panel
 * already uses, so what the user scans is the search's own data and the bubble only
 * has to say what it means.
 *
 * Pure functions returning HTML strings: no DOM here, so the tests are plain node.
 */

import { escapeHtml } from './markdown.js';

const rupees = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
const has = (v) => v !== null && v !== undefined && v !== '' && !(typeof v === 'number' && Number.isNaN(v));

/** Rules are for the ledger; the row says the reason in words. */
const withoutRuleIds = (text) => String(text ?? '').replace(/\s*\([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\)/g, '').trim();

function rating(value) {
  return has(value) ? `<span class="rrating">★ ${Number(value).toFixed(1)}</span>` : '';
}

/**
 * One row per restaurant: name, cuisine, rating, distance, ETA, cheapest dish.
 * Anything the payload does not have is left out rather than printed as a hole.
 */
export function restaurantCards(rows = []) {
  const list = (rows ?? []).filter((row) => row?.name);
  if (!list.length) return '';
  const cards = list.map((row) => {
    const meta = [];
    if (has(row.cuisine)) meta.push(`<span class="rmeta-item">${escapeHtml(row.cuisine)}</span>`);
    if (has(row.distance_km)) meta.push(`<span class="rmeta-item">${Number(row.distance_km).toFixed(1)} km</span>`);
    if (has(row.eta_minutes)) meta.push(`<span class="rmeta-item">${Number(row.eta_minutes)} min</span>`);
    if (has(row.from)) meta.push(`<span class="rmeta-item rfrom">from ${rupees(row.from)}</span>`);
    if (row.opens_now === false) meta.push('<span class="rmeta-item rshut">closed now</span>');
    const note = row.alternative_for
      ? `<div class="rnote">not ${escapeHtml(row.alternative_for)}, but it fits the rest</div>`
      : '';
    // Tapping the row asks for that restaurant's menu, the same as typing its name,
    // so the row says so and can be reached from the keyboard.
    return `<div class="rcard" role="button" tabindex="0" data-restaurant="${escapeHtml(row.name)}">
  <div class="rrow"><span class="rname">${escapeHtml(row.name)}</span>${rating(row.rating)}</div>
  <div class="rmeta">${meta.join('')}<span class="ropen">menu ›</span></div>${note}
</div>`;
  });
  return `<div class="rcards">${cards.join('')}</div>`;
}

const VEG_CLASS = { veg: 'veg', egg: 'egg', eggetarian: 'egg', nonveg: 'nonveg', non_veg: 'nonveg' };

/**
 * One row per dish: name, price, veg/egg/non-veg, spice, allergens as tags. A dish
 * the profile rules refuse is shown and marked, never quietly dropped: "why can't I
 * have that?" is a question the row has to answer.
 */
export function dishCards(cards = {}) {
  const rows = (cards?.rows ?? []).filter((row) => row?.name);
  if (!rows.length) return '';
  const restaurant = cards.restaurant ?? {};
  const where = [
    has(restaurant.cuisine) ? escapeHtml(restaurant.cuisine) : '',
    has(restaurant.distance_km) ? `${Number(restaurant.distance_km).toFixed(1)} km` : '',
  ].filter(Boolean).join(' · ');
  const head = has(restaurant.name)
    ? `<div class="dhead"><span class="drest">${escapeHtml(restaurant.name)}</span>${where ? `<span class="dsub">${where}</span>` : ''}</div>`
    : '';
  const list = rows.map((row) => {
    const diet = String(row.veg_type ?? '').toLowerCase();
    const dot = `<span class="vdot ${VEG_CLASS[diet] ?? 'veg'}"></span>`;
    const tags = [];
    if (diet) tags.push(`<span class="dtag">${escapeHtml(diet === 'nonveg' ? 'non-veg' : diet)}</span>`);
    if (has(row.spice_level)) tags.push(`<span class="dtag">spice ${Number(row.spice_level)}</span>`);
    for (const allergen of row.allergens ?? []) tags.push(`<span class="dtag allergen">${escapeHtml(String(allergen).replace(/_/g, ' '))}</span>`);
    if (row.blocked) tags.push('<span class="dtag blocked">blocked</span>');
    const why = row.blocked && row.reason ? `<div class="dwhy">${escapeHtml(withoutRuleIds(row.reason))}</div>` : '';
    const price = has(row.price) ? `<span class="dprice">${rupees(row.price)}</span>` : '';
    // The row carries the dish id and whether the profile refuses it: the Add and
    // the stepper are drawn into .dact from the cart, in app.js.
    return `<div class="dcard" data-dish-id="${escapeHtml(row.id ?? '')}" data-dish-name="${escapeHtml(row.name)}" data-blocked="${row.blocked ? '1' : '0'}">
  <div class="dmain">
    <div class="drow">${dot}<span class="dname">${escapeHtml(row.name)}</span>${price}</div>
    <div class="dtags">${tags.join('')}</div>${why}
  </div>
  <div class="dact"></div>
</div>`;
  });
  return `<div class="dcards">${head}${list.join('')}</div>`;
}

/** Whichever list the turn produced, or nothing at all. */
export function cardsHtml(cards) {
  if (!cards?.rows?.length) return '';
  if (cards.kind === 'restaurants') return restaurantCards(cards.rows);
  if (cards.kind === 'dishes') return dishCards(cards);
  return '';
}
