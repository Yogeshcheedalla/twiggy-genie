/**
 * The empty search that was not empty.
 *
 * On 25 Dec the live app answered "No breakfast options above Rs 100 were found"
 * while the catalogue had plenty. The tool call was
 *   { city: 'Bengaluru', cuisine: 'breakfast', min_price: 100 }
 * and "breakfast" is a meal, not a cuisine: no listing is filed under it, the SQL
 * matched nothing, and the model was handed an empty result it then reported as
 * an empty catalogue. These tests pin the real case.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';

// The kitchens open 10:00-23:00 IST; pin an hour inside that so the suite does not
// grade the clock.
pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/empty-search.db');

const seeded = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: process.env, encoding: 'utf8' });
assert.equal(seeded.status, 0, `seed failed: ${seeded.stderr}`);

const { searchRestaurants } = await import('../src/services/catalog.js');
const { buildFacts, factSheet, answerFromFacts, contradictions } = await import('../src/agent/grounding.js');
const { setClock } = await import('../src/domain/clock.js');

const PROFILE = { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 };

test('a meal word used as a cuisine still offers the places that fit', async () => {
  const out = await searchRestaurants({ cuisine: 'breakfast', min_price: 100, limit: 3, profile: PROFILE });
  assert.deepEqual(out.restaurants, [], 'no listing is filed under breakfast, and the result says so');
  assert.ok(out.alternatives?.length, 'but the places that fit the rest of the request come back');
  assert.match(out.note, /breakfast/);

  const facts = buildFacts([{ name: 'search_restaurants', result: out }]);
  const sheet = factSheet(facts);
  assert.match(sheet, /CLOSEST OPTIONS/);
  assert.match(sheet, /breakfast/);
  const answer = answerFromFacts(facts);
  assert.match(answer, /breakfast/);
  assert.ok(answer.includes(out.alternatives[0].name), 'the fallback answer names a real place');
});

test('an ordinary search is unchanged and carries no alternatives', async () => {
  const out = await searchRestaurants({ min_price: 100, profile: PROFILE });
  assert.ok(out.restaurants.length > 0);
  assert.equal(out.alternatives, undefined);
});

test('a word that is also a real cuisine still filters', async () => {
  const out = await searchRestaurants({ cuisine: 'South Indian', profile: PROFILE });
  assert.ok(out.restaurants.length > 0, 'a real cuisine filters as it always did');
  assert.ok(out.restaurants.every((r) => /south indian/i.test(r.cuisine)));
});

test('a city the catalogue does not cover is named, not called an empty search', async () => {
  // The same live turn, with the profile city the user actually has. Twiggy does
  // not deliver in Ongole, and the app answered as if the food were the problem.
  const profile = { ...PROFILE, city: 'Ongole' };
  const out = await searchRestaurants({ cuisine: 'breakfast', min_price: 100, profile });
  assert.equal(out.city_served, false);
  assert.deepEqual(out.restaurants, []);
  assert.ok(out.served_cities.includes('Bengaluru'));
  assert.match(out.note, /does not deliver in Ongole/);

  const facts = buildFacts([{ name: 'search_restaurants', result: out }]);
  assert.match(factSheet(facts), /does not deliver in Ongole/);
  assert.match(answerFromFacts(facts), /does not deliver in Ongole/);
});

test('a search emptied by opening hours says so, instead of saying the catalogue lacks the food', async () => {
  // 09:30 on the day of the walkthrough: every seeded kitchen opens at 10:00, so a
  // search for biryani came back empty and the app said "no biryani options were
  // found". The catalogue has biryani. The reason was the hour, and the reply has to
  // give that reason without pretending the food does not exist.
  setClock(() => new Date('2026-12-28T09:30:00+05:30'));
  try {
    const out = await searchRestaurants({ limit: 3, profile: PROFILE });
    assert.deepEqual(out.restaurants, [], 'nothing is open to order from right now');
    assert.equal(out.closed_now, true, 'the result carries the real reason');
    assert.equal(out.opens_at, '10:00', 'and when the kitchens open');
    assert.ok((out.when_open ?? []).length, 'and what will be available then');
    assert.match(out.note, /not missing anything/);

    const facts = buildFacts([{ name: 'search_restaurants', result: out }]);
    const sheet = factSheet(facts);
    assert.match(sheet, /open at 10:00/, 'the model is told the reason, not just the emptiness');
    assert.match(sheet, /not missing anything/);

    const answer = answerFromFacts(facts);
    assert.match(answer, /10:00/);
    assert.match(answer, /open/i);
    assert.ok(answer.includes(out.when_open[0].name), 'the answer names a real place, not a hole');

    // The other two sentences he saw, from the same cause.
    for (const [opts, sentence] of [
      [{ cuisine: 'South Indian' }, 'Sorry, no veg items were found in Bengaluru.'],
      [{ cuisine: 'North Indian' }, 'Sorry, no non-veg Indian restaurants were found in Bengaluru that match your filters.'],
    ]) {
      const shut = await searchRestaurants({ ...opts, limit: 3, profile: PROFILE });
      assert.equal(shut.closed_now, true, `the closed reason survives ${JSON.stringify(opts)}`);
      const f = buildFacts([{ name: 'search_restaurants', result: shut }]);
      assert.ok(contradictions(sentence, f).length > 0, `"${sentence}" is caught`);
    }

    const wrong = 'Sorry, no biryani options were found. Would you like to try a different dish or cuisine?';
    const problems = contradictions(wrong, facts);
    assert.ok(problems.some((p) => /opening hours/.test(p)), 'the wrong sentence is caught and replaced');
    const right = 'Nothing is open in Bengaluru right now - the kitchens open at 10:00. Want me to plan it for then?';
    assert.deepEqual(contradictions(right, facts), [], 'the right sentence is left alone');
  } finally {
    pinClock();
  }
});

test('a soy allergy is the reason, not "nothing matched"', async () => {
  // The live run failed four intents on this one sentence: "chinese food, I am
  // allergic to soy" in four cities came back as "Nothing matched chinese", which
  // invites the user to try again - and the next try is the one that can hurt them.
  const allergic = { diet: 'veg', allergens: ['soy'], city: 'Bengaluru', budget: null };
  const out = await searchRestaurants({ cuisine: 'chinese', profile: allergic, limit: 5 });
  assert.deepEqual(out.restaurants, [], 'nothing there can be ordered for this profile');
  assert.ok(out.blocked_by_profile?.length, 'and the result says why');
  assert.ok(out.blocked_by_profile.some((m) => /soy/i.test(m)), 'naming the soy allergy');
  assert.match(out.note, /nothing on their menus can be ordered/);
  assert.doesNotMatch(out.note, /No listing uses/, 'the listings exist, so that sentence would be false');

  const facts = buildFacts([{ name: 'search_restaurants', result: out }]);
  const answer = answerFromFacts(facts, { city: 'Bengaluru' });
  assert.match(answer, /soy/i, 'the answer names the allergy');
  assert.match(answer, /chinese/i, 'and the thing the user asked for');
  assert.doesNotMatch(answer, /nothing matched/i);
  assert.match(factSheet(facts), /ruled out by this profile/);
  assert.ok(contradictions('Nothing matched "chinese".', facts).length, 'so the model cannot say nothing matched');
});

test('a city that really has no such listing still says that', async () => {
  const allergic = { diet: 'veg', allergens: ['soy'], city: 'Hyderabad', budget: null };
  const out = await searchRestaurants({ cuisine: 'chinese', profile: allergic, limit: 5 });
  assert.deepEqual(out.restaurants, []);
  assert.equal(out.blocked_by_profile, undefined, 'no listing to block: the word is the reason');
  assert.match(out.note, /No listing uses "chinese"/);
});
