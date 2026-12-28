/**
 * Messy, real phrasing.
 *
 * The 40-intent eval is a script: every message in it was written to be parsed.
 * The app shipped twice while that eval passed 40/40, because real messages are
 * not written for a parser. "romantic date" is not a restaurant, and
 * "breakfast above 100" is a meal and a price floor; both used to come back as
 * "I could not find a restaurant called ...".
 *
 * These tests drive the same HTTP surface the browser uses, with the phrasing
 * that actually broke it, and check the outcome rather than the wording.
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
process.env.SQLITE_PATH = path.join(ROOT, 'data/phrasing.db');
process.env.LLM_PROVIDER = 'stub';

const { parseIntent } = await import('../src/agent/stub.js');
const { createApp } = await import('../src/http/app.js');
const { migrate, query } = await import('../src/db/index.js');
const { createUser, issueToken } = await import('../src/services/accounts.js');

await migrate();
{
  const { rows } = await query('SELECT COUNT(*) AS n FROM restaurants');
  if (!Number(rows[0]?.n ?? 0)) {
    const run = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: { ...process.env }, encoding: 'utf8' });
    assert.equal(run.status, 0, `seed failed: ${run.stderr}`);
  }
}

const server = createApp().listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

async function signUp(profile = {}) {
  const user = await createUser({
    email: `phrasing-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@twiggy.test`,
    address_line: `9 Test Street, ${profile.city ?? 'Bengaluru'}`,
    diet: 'veg',
    allergens: [],
    city: 'Bengaluru',
    ...profile,
  });
  const token = await issueToken(user.id, { kind: 'session', ttlDays: 1 });
  return { token: token.token, userId: user.id };
}

async function say(token, text) {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, history: [] }),
  });
  const raw = await res.text();
  const events = raw.split('\n\n')
    .map((c) => c.replace(/^data: /, '').trim())
    .filter(Boolean)
    .map((c) => { try { return JSON.parse(c); } catch { return null; } })
    .filter(Boolean);
  const cart = await (await fetch(`${base}/api/cart`, { headers: { authorization: `Bearer ${token}` } })).json();
  return { reply: events.find((e) => e.type === 'final')?.reply ?? '', cart };
}

const CLAIMS_MISSING_RESTAURANT = /could not find a restaurant called/i;
const DID_SOMETHING = /which one\?|shall i place it\?|instead\?|want me to/i;

/** Every phrase must do something: offer real options, or ask a question it can act on. */
function assertSensible(text, reply) {
  assert.doesNotMatch(reply, CLAIMS_MISSING_RESTAURANT, `"${text}" claimed a restaurant was missing: ${reply}`);
  assert.match(reply, DID_SOMETHING, `"${text}" did not offer options or ask a usable question: ${reply}`);
  assert.match(reply, /\?/, `"${text}" did not ask anything: ${reply}`);
}

/* ------------------------------------------------------------ the parsing -- */

test('an occasion is not a restaurant name', () => {
  const intent = parseIntent('romantic date');
  assert.equal(intent.restaurantName, null);
  assert.equal(intent.occasion, 'date');
});

test('a meal word and a price floor are both read', () => {
  const intent = parseIntent('breakfast above 100');
  assert.equal(intent.restaurantName, null, 'a meal plus a bound is not a restaurant name');
  assert.equal(intent.meal, 'breakfast');
  assert.equal(intent.budgetMin, 100, '"above 100" is a floor, and the parser used to drop it');
  assert.equal(intent.budget, null);
});

test('a ceiling and a floor can both be present, and neither eats the other', () => {
  const intent = parseIntent('breakfast above 100 and under 300');
  assert.equal(intent.budgetMin, 100);
  assert.equal(intent.budget, 300);
});

test('a bare restaurant name still reads as one', () => {
  assert.equal(parseIntent('Tadka Cafe 73').restaurantName, 'Tadka Cafe 73');
  assert.equal(parseIntent('order from Tadka Cafe 73').restaurantName, 'Tadka Cafe 73');
});

test('vague asks are not read as restaurant names either', () => {
  for (const text of ['surprise me', 'I am hungry', 'something nice', 'hello there']) {
    assert.equal(parseIntent(text).restaurantName, null, `"${text}" should not be a restaurant name`);
  }
});

/* --------------------------------------------------------- the whole turn -- */

test('"romantic date" gets real options instead of a missing-restaurant error', async () => {
  const { token } = await signUp();
  const { reply } = await say(token, 'romantic date');
  assertSensible('romantic date', reply);
  assert.match(reply, /Rs \d+/, 'the options should carry prices');
});

test('"breakfast above 100" keeps the floor and offers breakfast places', async () => {
  const { token } = await signUp();
  const { reply } = await say(token, 'breakfast above 100');
  assertSensible('breakfast above 100', reply);
  assert.match(reply, /100/, 'the Rs 100 floor should still be visible in the answer');
});

test('a long, messy sentence still lands on something', async () => {
  const { token } = await signUp();
  const { reply, cart } = await say(token, 'something spicy under 300 arriving in 30 minutes no peanuts');
  assertSensible('spicy under 300', reply);
  if (cart.items?.length) assert.ok(cart.totals.total <= 300, `total ${cart.totals.total} should stay under the stated 300`);
});

test('"surprise me" and "I am hungry" both do something useful', async () => {
  const { token } = await signUp();
  assertSensible('surprise me', (await say(token, 'surprise me')).reply);
  const { token: t2 } = await signUp();
  assertSensible('I am hungry', (await say(t2, 'I am hungry')).reply);
});

test('"veg dinner for two under 500" respects the budget and the diet', async () => {
  const { token } = await signUp();
  const { reply, cart } = await say(token, 'veg dinner for two under 500');
  assertSensible('veg dinner for two under 500', reply);
  if (cart.items?.length) {
    assert.ok(cart.totals.total <= 500, `total ${cart.totals.total} should stay under 500`);
    for (const item of cart.items) assert.notEqual(item.veg_type, 'nonveg', `${item.name} is not veg`);
  }
});

test('a named restaurant that does exist is the one that answers', async () => {
  const { token } = await signUp();
  const { reply } = await say(token, 'order from Tadka Cafe 73');
  assert.match(reply, /Tadka Cafe 73/i, `expected the named restaurant in: ${reply}`);
  assert.doesNotMatch(reply, CLAIMS_MISSING_RESTAURANT);
});

test('a named restaurant that does not exist falls back to a search', async () => {
  const { token } = await signUp();
  const { reply } = await say(token, 'order from Pizza Palace');
  assert.doesNotMatch(reply, CLAIMS_MISSING_RESTAURANT);
  assert.match(reply, /Pizza Palace/i, 'say which name did not match');
  assert.match(reply, /which one\?/i, 'and then offer what is actually available');
});

test('a misspelled cuisine is still a cuisine', async () => {
  const { token } = await signUp({ city: 'Mumbai' });
  const { reply } = await say(token, 'biriyani pls');
  assert.doesNotMatch(reply, CLAIMS_MISSING_RESTAURANT);
  assert.match(reply, /biryani|biriyani/i, `expected a biryani answer, got: ${reply}`);
  assert.match(reply, /Rs \d+/, 'a real dish with a real price');
});

test('genuinely unparseable input asks one useful question', async () => {
  const { token } = await signUp();
  const { reply } = await say(token, 'asdkj qwe');
  assert.doesNotMatch(reply, CLAIMS_MISSING_RESTAURANT, 'gibberish is not a missing restaurant');
  assert.match(reply, /\?/, `expected a question, got: ${reply}`);
  // Either real places with prices, or the choices the app can act on - never a shrug.
  assert.match(reply, /Rs \d+|cuisine|dish|budget/i, `the question should be answerable: ${reply}`);
});

test('an ETA that cannot be met is answered, not quietly dropped', async () => {
  // "something that arrives in 2 minutes" fell to the stub, which read the 2 as no
  // constraint at all (the parser wanted two digits) and asked what he was in the
  // mood for. The constraint has to be answered with a number.
  const { token } = await signUp({ city: 'Bengaluru' });
  const { reply } = await say(token, 'something that arrives in 2 minutes');
  assert.match(reply, /2 minutes/i, `the reply should name the ETA asked for, got: ${reply}`);
  assert.match(reply, /fastest is \d+ minutes/i, `and the fastest that exists, got: ${reply}`);
  assert.match(reply, /Rs \d+/, 'with real places behind it');
});

test('a one-digit ETA is read as a constraint at all', async () => {
  const { parseIntent } = await import('../src/agent/stub.js');
  assert.equal(parseIntent('something that arrives in 2 minutes', { diet: 'veg', city: 'Bengaluru' }).maxEta, 2);
  assert.equal(parseIntent('a dosa in 5 minutes', { diet: 'veg', city: 'Bengaluru' }).maxEta, 5);
});
