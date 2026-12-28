/**
 * A budget the search can see.
 *
 * He typed "order a dosa" on a profile with a Rs 1 budget and the app answered
 * "I found Masala Dosa at both Sweet Corner 85 (Rs 272) and Chaat Hub 1 (Rs 343)".
 * The budget was only enforced later, at preview_order, so the first answer offered
 * food the user could not afford - which reads as the budget rule not working at
 * all. The search knows the budget, so the first answer has to as well.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';

pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/budget-search.db');

const seeded = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: process.env, encoding: 'utf8' });
assert.equal(seeded.status, 0, `seed failed: ${seeded.stderr}`);

const { searchRestaurants } = await import('../src/services/catalog.js');
const { buildFacts, factSheet, answerFromFacts } = await import('../src/agent/grounding.js');

const PROFILE = { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 };

test('a budget below the cheapest dish says so, and names the cheapest', async () => {
  const out = await searchRestaurants({ limit: 3, profile: { ...PROFILE, budget: 1 } });
  assert.equal(out.over_budget, true, 'the search carries the reason');
  assert.deepEqual(out.restaurants, [], 'and does not hand back food the budget cannot buy');
  assert.equal(out.budget, 1);
  assert.ok(out.cheapest?.name, 'it names the cheapest that fits the rest of the request');
  assert.ok(Number(out.cheapest.price) > 1);
  assert.match(out.note, /Rs 1 budget/);

  const facts = buildFacts([{ name: 'search_restaurants', result: out }]);
  const sheet = factSheet(facts);
  assert.match(sheet, /Rs 1 budget/);
  assert.match(sheet, /Do not offer a dish above the budget/);

  const answer = answerFromFacts(facts);
  assert.match(answer, /Nothing in Bengaluru fits a Rs 1 budget/);
  assert.ok(answer.includes(out.cheapest.name), 'the fallback answer names the cheapest place');
});

test('a budget that does cover something changes nothing', async () => {
  const out = await searchRestaurants({ limit: 3, profile: PROFILE });
  assert.equal(out.over_budget, undefined);
  assert.ok(out.restaurants.length > 0);
  assert.equal(factSheet(buildFacts([{ name: 'search_restaurants', result: out }])).includes('Rs 500 budget'), false);
});

test('a profile with no budget is untouched', async () => {
  const out = await searchRestaurants({ limit: 3, profile: { diet: 'veg', allergens: [], city: 'Bengaluru' } });
  assert.equal(out.over_budget, undefined);
  assert.ok(out.restaurants.length > 0);
});
