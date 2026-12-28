/**
 * The grounding layer on its own: what the tools returned, what the model is
 * allowed to say about it, and where a reply disagrees with its own payload.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { buildFacts, factSheet, contradictions, answerFromFacts, factsAreEmpty } = await import('../src/agent/grounding.js');

const SEARCH = {
  name: 'search_restaurants',
  args: { cuisine: 'South Indian' },
  result: {
    ok: true,
    restaurants: [
      { name: 'Sweet Corner 85', cuisine: 'South Indian', eta_minutes: 22, cheapest_matching_dish: 272, rating: 4.6, open_hours: '10:00-23:00', opens_now: true },
      { name: 'Chaat Hub 1', cuisine: 'South Indian', eta_minutes: 41, cheapest_matching_dish: 228, rating: 4.7, open_hours: '10:00-23:00', opens_now: true },
    ],
    count: 2,
  },
};

const MENU = {
  name: 'get_menu',
  args: { restaurant_id: 'R085' },
  result: {
    ok: true,
    restaurant: { name: 'Sweet Corner 85', cuisine: 'South Indian', open_hours: '10:00-23:00' },
    dishes: [
      { name: 'Masala Dosa', price: 272, veg_type: 'veg', eta_minutes: 22, blocked: false },
      { name: 'Prawn Curry', price: 343, veg_type: 'nonveg', eta_minutes: 22, blocked: true, blocked_rules: [{ rule: 'ALLERGEN', message: 'shellfish' }] },
    ],
  },
};

test('the payload carries what the tools returned, and nothing else', () => {
  const facts = buildFacts([SEARCH, MENU]);
  assert.equal(facts.restaurants.length, 2);
  assert.deepEqual(facts.restaurants.map((r) => r.name).sort(), ['Chaat Hub 1', 'Sweet Corner 85']);
  assert.equal(facts.counts.search_rows, 2);
  // A blocked dish is not a fact a reply may offer.
  assert.deepEqual(facts.dishes.map((d) => d.name), ['Masala Dosa']);
  assert.equal(facts.counts.menu_dishes, 1);
});

test('an empty turn says so instead of pretending to know anything', () => {
  const facts = buildFacts([]);
  assert.equal(factsAreEmpty(facts), true);
  assert.match(factSheet(facts), /none yet\. You have no facts/);
});

test('the fact sheet lists names, prices and ETAs, and the counts', () => {
  const sheet = factSheet(buildFacts([SEARCH, MENU]));
  assert.match(sheet, /Sweet Corner 85 \| cuisine South Indian \| from Rs 272 \| 22 min/);
  assert.match(sheet, /Masala Dosa at Sweet Corner 85 \| Rs 272 \| veg/);
  assert.match(sheet, /2 restaurant row\(s\) from 1 search\(es\), 1 available dish\(es\)/);
  assert.doesNotMatch(sheet, /Prawn Curry/, 'a blocked dish must not reach the model as an option');
});

test('claiming nothing matched while rows came back is a contradiction', () => {
  const facts = buildFacts([SEARCH]);
  const problems = contradictions('I could not find any restaurants matching that.', facts);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /nothing matched while the tools returned 2 restaurant row\(s\)/);
});

test('saying nothing matched when the payload is genuinely empty is not a contradiction', () => {
  const facts = buildFacts([{ name: 'search_restaurants', result: { ok: true, restaurants: [], count: 0 } }]);
  assert.deepEqual(contradictions('Nothing in Bengaluru matched that.', facts), []);
});

test('a restaurant name no tool returned is caught', () => {
  const facts = buildFacts([SEARCH]);
  const problems = contradictions('Spice Palace 99 has great dosas.', facts);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /named "Spice Palace 99"/);
});

test('a restaurant name that did come back is not flagged', () => {
  const facts = buildFacts([SEARCH]);
  assert.deepEqual(contradictions('Sweet Corner 85 has Masala Dosa for Rs 272.', facts), []);
});

test('the deterministic answer is built from the payload, not from the model', () => {
  const facts = buildFacts([SEARCH]);
  const answer = answerFromFacts(facts, { city: 'Bengaluru' });
  assert.match(answer, /Sweet Corner 85 \(South Indian, from Rs 272, 22 min\)/);
  assert.match(answer, /Chaat Hub 1/);
  assert.match(answer, /Which one\?/);

  const empty = answerFromFacts(buildFacts([]), { city: 'Bengaluru' });
  assert.match(empty, /Nothing in Bengaluru matched that/);
});

test('a raw tool error in the reply is a contradiction, not an answer', () => {
  const facts = buildFacts([{ name: 'add_to_cart', result: { ok: false, error: { code: 'BAD_QTY', message: 'qty must be a whole number between 1 and 20' } } }, SEARCH]);
  const problems = contradictions('qty must be a whole number between 1 and 20', facts);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /raw tool error/);
});

/**
 * The other half of the empty-search bug, reported on the live app on 27 Dec.
 *
 * "chicken biryani" matched no listing. The tool said so in a note and put the
 * places that fit everything else in `alternatives`. The reply then offered them
 * as "the closest matches that fit your request" without ever saying the
 * catalogue has no chicken biryani, which reads as a broken search rather than a
 * dish that is not there.
 */
const SEARCH_NO_MATCH = {
  name: 'search_restaurants',
  args: { text: 'chicken biryani' },
  result: {
    ok: true,
    restaurants: [],
    count: 0,
    applied_filters: { city: 'Bengaluru', text: 'chicken biryani' },
    alternatives: [
      { name: 'Sweet Corner 85', cuisine: 'South Indian', eta_minutes: 22, cheapest_matching_dish: 272, rating: 4.6, open_hours: '10:00-23:00', opens_now: true },
      { name: 'Urban Junction 109', cuisine: 'Street Food', eta_minutes: 25, cheapest_matching_dish: 92, rating: 4.4, open_hours: '10:00-23:00', opens_now: true },
    ],
    note: 'No listing uses "chicken biryani" as a cuisine or a name. Without that word, 2 place(s) fit the rest of the request; they are in alternatives.',
  },
};

test('offering the closest options as matches, without saying the word is missing, is a contradiction', () => {
  const facts = buildFacts([SEARCH_NO_MATCH]);
  const said = 'Here are the closest matches that fit your request: Sweet Corner 85 (South Indian, Rs 272, 22 min). Which one would you like to order?';
  const problems = contradictions(said, facts);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /chicken biryani/);
  assert.match(problems[0], /not in the catalogue/);
});

test('saying the word is missing, then offering them, is not a contradiction', () => {
  const facts = buildFacts([SEARCH_NO_MATCH]);
  const honest = 'Nothing on Twiggy lists "chicken biryani" as a cuisine or a name. These fit your budget and diet instead: Sweet Corner 85 (South Indian, from Rs 272, 22 min). Which one?';
  assert.deepEqual(contradictions(honest, facts), []);
});

test('the deterministic answer names what was searched and labels the alternatives', () => {
  const facts = buildFacts([SEARCH_NO_MATCH]);
  const answer = answerFromFacts(facts, { city: 'Bengaluru' });
  assert.match(answer, /Nothing on Twiggy lists "chicken biryani"/);
  assert.match(answer, /fit your budget and diet/);
  assert.match(answer, /Sweet Corner 85/);
});

/**
 * The named-restaurant case, found by the cold test on 27 Dec.
 *
 * When someone names a restaurant, the turn can carry a menu and no search row,
 * so the restaurant in the payload has no price and no ETA of its own. The
 * deterministic answer used to print the holes: "Sweet Corner 85 (South Indian,
 * from price unknown, ? min)" - while the menu two lines above it held the price.
 */
test('a restaurant known only from its menu is described without placeholders', () => {
  const facts = buildFacts([MENU]);
  const answer = answerFromFacts(facts, { city: 'Bengaluru' });
  assert.doesNotMatch(answer, /price unknown/i);
  assert.doesNotMatch(answer, /\? min/);
  assert.match(answer, /Sweet Corner 85/);
  assert.match(answer, /Rs 272/, 'the price the menu did carry should be used');
});

test('a restaurant with no price and no menu is named without inventing either', () => {
  const facts = buildFacts([{ name: 'get_menu', result: { ok: true, restaurant: { name: 'Sweet Corner 85', cuisine: 'South Indian' }, dishes: [] } }]);
  const answer = answerFromFacts(facts, { city: 'Bengaluru' });
  assert.doesNotMatch(answer, /price unknown/i);
  assert.doesNotMatch(answer, /\? min/);
  assert.match(answer, /Sweet Corner 85/);
});

test('a turn that opened a menu draws the dishes, not the restaurant row', async () => {
  const { cardsFromFacts } = await import('../src/agent/grounding.js');
  const cards = cardsFromFacts(buildFacts([SEARCH, MENU]));
  assert.equal(cards.kind, 'dishes', 'the menu is what the user asked for');
  assert.equal(cards.restaurant.name, 'Sweet Corner 85');
  assert.ok(cards.rows.some((row) => row.name === 'Masala Dosa'), 'the dish rows come from the menu');
  assert.ok(cards.rows.some((row) => row.blocked), 'and a refused dish is carried, so the row can explain it');
  const searchOnly = cardsFromFacts(buildFacts([SEARCH]));
  assert.equal(searchOnly.kind, 'restaurants', 'a search on its own still draws restaurants');
});

test('a dish row carries the id the chat needs to add it', async () => {
  const { cardsFromFacts } = await import('../src/agent/grounding.js');
  const withIds = {
    ...MENU,
    result: { ...MENU.result, dishes: MENU.result.dishes.map((dish, i) => ({ ...dish, id: `D000${i + 1}` })) },
  };
  const cards = cardsFromFacts(buildFacts([withIds]));
  assert.equal(cards.kind, 'dishes');
  assert.deepEqual(cards.rows.map((row) => row.id), ['D0001', 'D0002'], 'every row, blocked or not, knows its dish id');
});
