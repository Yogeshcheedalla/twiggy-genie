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

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/empty-search.db');

const seeded = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: process.env, encoding: 'utf8' });
assert.equal(seeded.status, 0, `seed failed: ${seeded.stderr}`);

const { searchRestaurants } = await import('../src/services/catalog.js');
const { buildFacts, factSheet, answerFromFacts } = await import('../src/agent/grounding.js');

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
