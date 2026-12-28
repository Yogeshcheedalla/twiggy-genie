/**
 * Conversation-level tests.
 *
 * The guardrail tests check rules; these check that a conversation can actually
 * happen. They exist because the live app shipped with a loop: every message got
 * the same opening question back, and no test noticed, because every test sent
 * one message. These drive the real HTTP surface the browser uses, with the same
 * history the browser now sends.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pinClock } from './fixed-clock.js';

// The kitchens open 10:00-23:00 IST; pin an hour inside that so the suite does not
// grade the clock.
pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
const DB = path.join(ROOT, 'data/conversation.db');
process.env.SQLITE_PATH = DB;
process.env.LLM_PROVIDER = 'stub';

const { createApp } = await import('../src/http/app.js');
const { migrate, query } = await import('../src/db/index.js');
const { createUser, issueToken } = await import('../src/services/accounts.js');

await migrate();
const seeded = await query('SELECT COUNT(*) AS n FROM restaurants');
if (!Number(seeded.rows[0]?.n ?? 0)) {
  const run = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: { ...process.env, SQLITE_PATH: DB }, encoding: 'utf8' });
  assert.equal(run.status, 0, `seed failed: ${run.stderr}`);
}

const server = createApp().listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

async function signUp(profile) {
  const user = await createUser({
    email: `convo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@twiggy.test`,
    address_line: `9 Test Street, ${profile.city ?? 'Bengaluru'}`,
    ...profile,
  });
  const token = await issueToken(user.id, { kind: 'session', ttlDays: 1 });
  return { userId: user.id, token: token.token };
}

/** One turn, exactly as public/app.js sends it. */
async function say(token, text, history = []) {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, history }),
  });
  const raw = await res.text();
  const events = raw.split('\n\n')
    .map((c) => c.replace(/^data: /, '').trim())
    .filter(Boolean)
    .map((c) => { try { return JSON.parse(c); } catch { return null; } })
    .filter(Boolean);
  return {
    reply: events.find((e) => e.type === 'final')?.reply ?? '',
    profile: events.find((e) => e.type === 'profile')?.profile ?? null,
    error: events.find((e) => e.type === 'error')?.message ?? null,
  };
}

async function me(token) {
  const res = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${token}` } });
  return (await res.json()).profile;
}

const OPENING = /what are you in the mood for/i;

test('the opening question is asked once, and an answer moves the conversation on', async () => {
  const { token } = await signUp({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const first = await say(token, 'hi');
  assert.equal(first.error, null);
  assert.match(first.reply, OPENING, 'first turn should ask what they want');

  const history = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: first.reply }];
  const second = await say(token, 'veg', history);
  assert.equal(second.error, null);
  assert.doesNotMatch(second.reply, OPENING, 'the same question again is the bug this test exists for');
  assert.match(second.reply, /which one\?/i, 'a diet on its own should produce options');
});

test('a diet stated in the chat is saved, so the guardrail follows it', async () => {
  const { token } = await signUp({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const history = [];
  for (const text of ['hi', 'veg']) {
    const turn = await say(token, text, history.slice(-12));
    history.push({ role: 'user', text }, { role: 'assistant', text: turn.reply });
  }
  const switched = await say(token, 'non veg', history.slice(-12));
  assert.equal(switched.profile?.diet, 'nonveg', 'the profile change is reported to the UI');
  assert.equal((await me(token)).diet, 'nonveg', 'and it is actually stored');
  assert.doesNotMatch(switched.reply, /keep it veg/i, 'the reply must not still say veg');
});

test('a multi-turn conversation ends in a placed order', async () => {
  // Mumbai has Biryani restaurants in the catalogue; Bengaluru does not, and the
  // point of this test is the conversation, not the dataset.
  const { token } = await signUp({ diet: 'nonveg', allergens: [], city: 'Mumbai' });
  const history = [];
  let last = await say(token, 'chicken biryani for two', history);
  history.push({ role: 'user', text: 'chicken biryani for two' }, { role: 'assistant', text: last.reply });
  assert.match(last.reply, /shall i place it\?/i, `expected a preview, got: ${last.reply}`);

  last = await say(token, 'yes', history.slice(-12));
  assert.match(last.reply, /^ordered\./i, `expected an order, got: ${last.reply}`);

  const orders = await (await fetch(`${base}/api/orders`, { headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(orders.orders.length, 1);
});

test('a stated budget caps the total, delivery and tax included', async () => {
  const { token } = await signUp({ diet: 'veg', allergens: ['tree_nut'], city: 'Bengaluru' });
  const turn = await say(token, 'a dessert under 150');
  assert.equal(turn.error, null);
  const cart = await (await fetch(`${base}/api/cart`, { headers: { authorization: `Bearer ${token}` } })).json();
  if (cart.items.length) {
    assert.ok(cart.totals.total <= 150, `total ${cart.totals.total} should be within the stated 150`);
  } else {
    assert.match(turn.reply, /under ₹?150|under Rs 150/i, 'if nothing fits, say so against the stated budget');
  }
});

test('a restaurant named in the message is the one that is priced', async () => {
  const { rows } = await query("SELECT name FROM restaurants WHERE city = 'Bengaluru' AND is_open = 1 LIMIT 5");
  assert.ok(rows.length, 'no restaurants seeded');
  const { token } = await signUp({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const name = rows[0].name;
  const turn = await say(token, `order from ${name}, whatever they recommend`);
  assert.match(turn.reply, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), `expected ${name} in: ${turn.reply}`);
});
