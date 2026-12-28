/**
 * A bare "menu" is a request for the catalogue.
 *
 * The live app answered "menu" with "Which restaurant would you like the menu
 * for?" - a question about a request that named no restaurant, when the catalogue
 * is exactly what was asked for. The search behind the catalogue is deterministic,
 * so the loop runs it and the reply is built from its rows instead of trusting the
 * model to decide whether the request was answerable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';

pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/bare-menu.db');

/** A model that answers a bare "menu" with a question and never calls a tool. */
const QUESTION = 'Which restaurant would you like the menu for?';
const fake = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: QUESTION } }] }));
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.LLM_PROVIDER = 'groq';
process.env.GROQ_API_KEY = 'test-key-not-a-real-one';
process.env.LLM_BASE_URL = `http://127.0.0.1:${fake.address().port}/openai/v1`;
process.env.LLM_MODEL = 'test-model';

const { migrate, query } = await import('../src/db/index.js');
const { createUser, getProfile } = await import('../src/services/accounts.js');
const { runAgent } = await import('../src/agent/loop.js');
const { bareMenuRequest } = await import('../src/agent/grounding.js');

await migrate();
{
  const { rows } = await query('SELECT COUNT(*) AS n FROM restaurants');
  if (!Number(rows[0]?.n ?? 0)) {
    const run = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: { ...process.env }, encoding: 'utf8' });
    assert.equal(run.status, 0, `seed failed: ${run.stderr}`);
  }
}

test.after(() => { fake.close(); });

test('a bare menu request is recognised, a named one is not', () => {
  for (const text of [
    'menu', 'Menu', 'menu please', 'the menu', 'show menu', 'show me the menu',
    'the menu please', "what's on the menu?", 'full menu', 'catalogue',
  ]) {
    assert.equal(bareMenuRequest(text), true, `should read as a bare menu request: ${text}`);
  }
  for (const text of [
    'menu at Chaat Hub 1', 'biryani menu', 'order a dosa', 'menu for two',
    'something spicy under 300', 'which restaurants are open now', '',
  ]) {
    assert.equal(bareMenuRequest(text), false, `should not read as a bare menu request: ${text}`);
  }
});

test('"menu" alone lists the catalogue instead of asking which restaurant', async () => {
  const u = await createUser({
    email: `menu-${Date.now()}@twiggy.test`,
    diet: 'veg',
    allergens: [],
    city: 'Bengaluru',
    address_line: '6 Test Lane, Bengaluru',
  });
  const result = await runAgent({ userId: u.id, profile: await getProfile(u.id), text: 'menu' });
  assert.doesNotMatch(result.reply, /which restaurant/i, `the question came back: ${result.reply}`);
  assert.equal(result.provider, 'catalogue', 'the catalogue is not left to the model');
  assert.ok(result.calls.some((c) => c.name === 'search_restaurants'), 'the catalogue was searched');
  assert.equal(result.cards?.kind, 'restaurants', 'the catalogue is what the chat draws');
  assert.ok((result.cards?.rows?.length ?? 0) >= 2, 'more than one kitchen is offered');
  assert.ok(result.reply.includes(result.cards.rows[0].name), `the reply names a kitchen: ${result.reply}`);
  assert.match(result.reply, /what Twiggy has/i, `and says it is the catalogue: ${result.reply}`);
});

test('a message that is only a restaurant name opens that menu', async () => {
  // The live app answered "Chaat Hub 1" with "Chaat Hub 1 is available. Would you
  // like to see their menu?" - a question the user had already answered by naming
  // the place. A row in the search result now taps into the same turn.
  const u = await createUser({
    email: `byname-${Date.now()}@twiggy.test`,
    diet: 'veg',
    allergens: [],
    city: 'Bengaluru',
    address_line: '7 Test Lane, Bengaluru',
  });
  const result = await runAgent({ userId: u.id, profile: await getProfile(u.id), text: 'Chaat Hub 1' });
  assert.equal(result.provider, 'catalogue', 'no model round trip is needed to open a menu');
  assert.equal(result.cards?.kind, 'dishes', 'the menu is what was asked for');
  assert.ok((result.cards?.rows?.length ?? 0) > 0, 'with its dishes');
  assert.ok(result.cards.rows.every((row) => row.id), 'and every row can be added from the chat');
  assert.match(result.reply, /menu at Chaat Hub 1/i, `the reply names the menu: ${result.reply}`);
});

test('a word that is not a restaurant name is left to the model', async () => {
  const u = await createUser({
    email: `byname2-${Date.now()}@twiggy.test`,
    diet: 'veg',
    allergens: [],
    city: 'Bengaluru',
    address_line: '8 Test Lane, Bengaluru',
  });
  const result = await runAgent({ userId: u.id, profile: await getProfile(u.id), text: 'biryani' });
  assert.notEqual(result.provider, 'catalogue', 'a dish is a search, not a menu');
});
