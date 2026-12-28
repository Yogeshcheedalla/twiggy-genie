/**
 * A dish named in the request.
 *
 * He typed "order peanut chikki" on a profile with a peanut allergy. The catalogue
 * has Peanut Chikki at Dosa Junction 7 in Bengaluru, tagged peanut. The search only
 * matched restaurant names and cuisines, found nothing, and the app answered "Nothing
 * matched "peanut chikki"" - never mentioning the allergy that is the whole reason it
 * cannot be ordered. The dish was there the entire time.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';

pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/dish-name.db');

const seeded = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: process.env, encoding: 'utf8' });
assert.equal(seeded.status, 0, `seed failed: ${seeded.stderr}`);

const { searchRestaurants } = await import('../src/services/catalog.js');
const { buildFacts, factSheet, answerFromFacts } = await import('../src/agent/grounding.js');

const ALLERGIC = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' };

test('a dish name the catalogue has is found, with its guardrail verdict', async () => {
  const out = await searchRestaurants({ text: 'peanut chikki', profile: ALLERGIC });
  assert.deepEqual(out.restaurants, [], 'it is a dish, not a restaurant');
  assert.ok(out.dish_matches?.length, 'but the dish is found by name');
  const first = out.dish_matches[0];
  assert.match(first.name, /chikki/i);
  assert.equal(first.blocked, true, 'and it is blocked for this profile');
  assert.match(first.blocked_reasons[0].message, /peanut/i, 'the reason names the allergen');
  assert.match(out.note, /peanut/i);
});

test('the sheet and the fallback answer say the allergen is why', async () => {
  const out = await searchRestaurants({ text: 'peanut chikki', profile: ALLERGIC });
  const facts = buildFacts([{ name: 'search_restaurants', result: out }]);
  const sheet = factSheet(facts);
  assert.match(sheet, /BLOCKED/);
  assert.match(sheet, /peanut/i);
  const answer = answerFromFacts(facts);
  assert.match(answer, /peanut/i, 'the sentence names the allergen');
  assert.match(answer, /can'?t order it/i);
});

test('the same dish is orderable when the profile has no allergy', async () => {
  const out = await searchRestaurants({ text: 'peanut chikki', profile: { ...ALLERGIC, allergens: [] } });
  assert.ok(out.dish_matches?.length);
  assert.equal(out.dish_matches[0].blocked, false);
  const answer = answerFromFacts(buildFacts([{ name: 'search_restaurants', result: out }]));
  assert.ok(answer.includes(out.dish_matches[0].restaurant), 'the answer names the real restaurant');
});
