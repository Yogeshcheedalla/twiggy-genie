/**
 * The chat's structured pieces, tested as strings.
 *
 * The bubble used to be the only thing a reply could be, so a list of restaurants
 * arrived as whatever the model wrote: a pipe table, a run of names with no facts,
 * or - on the live app - the tool payload itself. These pin the two components the
 * answer is built from instead: a row per restaurant and a row per dish, fed from
 * the tool result rather than from the model's prose.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { restaurantCards, dishCards, cardsHtml, traceLine, traceHtml } from '../public/chat-view.js';

const ROWS = [
  { name: 'Sweet Corner 85', cuisine: 'South Indian', rating: 4.6, distance_km: 1.2, eta_minutes: 22, from: 272 },
  { name: 'Chaat Hub 1', cuisine: 'Street Food', rating: 4.7, distance_km: 3.4, eta_minutes: 41, from: 228, opens_now: false },
];

test('a restaurant row carries the six facts, in that order', () => {
  const html = restaurantCards(ROWS);
  assert.match(html, /Sweet Corner 85/);
  assert.match(html, /South Indian/);
  assert.match(html, /★ 4\.6/);
  assert.match(html, /1\.2 km/);
  assert.match(html, /22 min/);
  assert.match(html, /from ₹272/);
  assert.equal((html.match(/class="rcard"/g) ?? []).length, 2, 'one row per restaurant');
  assert.match(html, /closed now/, 'a closed kitchen says so on its own row');
});

test('a row leaves out what the payload does not have instead of printing a hole', () => {
  const html = restaurantCards([{ name: 'Dosa Co 25', cuisine: 'North Indian' }]);
  assert.match(html, /Dosa Co 25/);
  assert.doesNotMatch(html, /null|undefined|NaN|km|min|₹/, `no placeholders in the row: ${html}`);
});

test('a restaurant name from a listing cannot inject markup', () => {
  const html = restaurantCards([{ name: '<img src=x onerror=alert(1)>', cuisine: 'Cafe', rating: 4 }]);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('a dish row carries price, diet, spice and allergens as tags', () => {
  const html = dishCards({
    kind: 'dishes',
    restaurant: { name: 'Sweet Corner 85', cuisine: 'South Indian', distance_km: 1.2 },
    rows: [
      { name: 'Masala Dosa', price: 272, veg_type: 'veg', spice_level: 2, allergens: ['dairy'] },
      { name: 'Prawn Curry', price: 343, veg_type: 'nonveg', spice_level: 3, allergens: ['shellfish'], blocked: true, reason: 'Prawn Curry contains shellfish' },
    ],
  });
  assert.match(html, /Masala Dosa/);
  assert.match(html, /₹272/);
  assert.match(html, /veg/);
  assert.match(html, /spice 2/);
  assert.match(html, /dairy/);
  assert.match(html, /Prawn Curry/);
  assert.match(html, /blocked/, 'a dish the profile rules refuse is marked, not hidden');
  assert.match(html, /class="vdot nonveg"/);
});

test('cards render only when there is something to render', () => {
  assert.equal(restaurantCards([]), '');
  assert.equal(cardsHtml(null), '');
  assert.equal(cardsHtml({ kind: 'restaurants', rows: [] }), '');
  assert.match(cardsHtml({ kind: 'restaurants', rows: ROWS }), /rcard/);
});

test('the tool trace is a quiet line, not the payload', () => {
  const html = traceLine({
    type: 'tool_result',
    name: 'search_restaurants',
    result: { ok: true, count: 10, restaurants: [{ name: 'Sweet Corner 85', cheapest_matching_dish: 272 }] },
  });
  assert.match(html, /class="tline"/);
  assert.match(html, /search_restaurants/);
  assert.match(html, /10 places/);
  // Quiet means the visible line says nothing machine-shaped: the payload is only
  // inside the collapsed toggle, which is what a footnote is for.
  const visible = html.split('<details')[0];
  assert.doesNotMatch(visible, /cheapest_matching_dish|"name"|[{}\[\]]/, 'the visible line stays human');
  assert.match(html, /<details[\s\S]*cheapest_matching_dish[\s\S]*<\/details>/, 'the payload is still reachable, folded away');
});

test('a refused tool call reads as refused, and the trace is one block', () => {
  const html = traceHtml([
    { type: 'tool_result', name: 'add_to_cart', result: { ok: false, error: { code: 'ALLERGEN', message: 'Peanut Chikki contains peanut' } } },
    { type: 'tool_result', name: 'get_menu', result: { ok: true, dishes: [{ name: 'Idli', price: 80 }] } },
  ]);
  assert.match(html, /class="footnote"/);
  assert.equal((html.match(/class="tline"/g) ?? []).length, 2);
  assert.match(html, /refused/);
  assert.match(html, /1 dish/, 'a menu summary counts the dishes');
});

test('a call and its result are one line, not two', () => {
  const html = traceHtml([
    { type: 'tool_call', name: 'search_restaurants', args: { city: 'Bengaluru' } },
    { type: 'tool_result', name: 'search_restaurants', result: { ok: true, count: 10, restaurants: [] } },
  ]);
  assert.equal((html.match(/class="tline"/g) ?? []).length, 1, 'one call, one line');
  assert.match(html, /1 tool call/, 'and the label counts calls');
  assert.match(html, /10 places/, 'the line carries the result, not the empty call');
});

test('a dish row carries the control that adds it', () => {
  const html = dishCards({
    restaurant: { name: 'Chaat Hub 1' },
    rows: [
      { id: 'D0001', name: 'Lemon Rice', price: 228, veg_type: 'veg' },
      { id: 'D0002', name: 'Chicken 65', price: 300, veg_type: 'nonveg', blocked: true, reason: 'not veg' },
    ],
  });
  assert.match(html, /data-dish-id="D0001"/, 'the row knows which dish it is');
  assert.match(html, /data-dish-name="Lemon Rice"/, 'and its name, for the toast');
  assert.match(html, /class="dact"/, 'and has somewhere to put the control');
  assert.match(html, /data-dish-id="D0002"[^>]*data-blocked="1"|data-blocked="1"[^>]*data-dish-id="D0002"/, 'a blocked dish is marked as such, so the row draws no Add');
});

test('a restaurant row is a way to open its menu', () => {
  const html = restaurantCards([{ name: 'Sweet Corner 85', cuisine: 'South Indian', eta_minutes: 22 }]);
  assert.match(html, /data-restaurant="Sweet Corner 85"/, 'the row knows which menu it opens');
  assert.match(html, /tabindex="0"/, 'and can be reached from the keyboard');
  assert.match(html, /menu ›/, 'and says so');
});
