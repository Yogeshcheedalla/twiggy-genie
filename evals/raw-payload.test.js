/**
 * A tool payload must never reach the bubble.
 *
 * On the live app the answer to "give me restaurants list" was the whole
 * search_restaurants result: every field, every nested sample dish, printed as
 * JSON in the chat. The model echoed the tool message it had been given - groq's
 * gpt-oss-20b does that under a plain "list" prompt - and nothing between the
 * model and the browser looked at the shape of the reply.
 *
 * These tests stand a fake provider in front of the app that echoes the payload
 * back, the way the model did, and pin what the user gets instead: prose built
 * from the same tool results, and a structured card list for the browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';

pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/raw-payload.db');

/** How the stand-in model answers once its tool has run. */
let mode = 'echo';

function fakeProvider() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      const toolMessage = [...(parsed.messages ?? [])].reverse().find((m) => m.role === 'tool');
      const message = toolMessage
        ? { role: 'assistant', content: answerWith(String(toolMessage.content ?? '')) }
        : {
            role: 'assistant',
            content: '',
            tool_calls: [{
              id: 'call_1',
              type: 'function',
              function: { name: 'search_restaurants', arguments: JSON.stringify({ limit: 4 }) },
            }],
          };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  return server;
}

function answerWith(payload) {
  if (mode === 'echo') return payload;
  if (mode === 'fenced') return `Here you go:\n\n\`\`\`json\n${payload}\n\`\`\`\n\nAnything else?`;
  if (mode === 'prose-then-payload') return `These are the places that fit:\n\n${payload}\n\nWhich one shall I open for you?`;
  if (mode === 'list-only') {
    // What the model actually wrote on the live app: ten bullets, no other prose.
    const { restaurants = [] } = JSON.parse(payload);
    return restaurants.map((r) => `- **${r.name}** (${r.cuisine}, ${r.rating} stars, ${r.eta_minutes} min)`).join('\n');
  }
  return 'plain answer';
}

const fake = fakeProvider();
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

process.env.LLM_PROVIDER = 'groq';
process.env.GROQ_API_KEY = 'test-key-not-a-real-one';
process.env.LLM_BASE_URL = `http://127.0.0.1:${fake.address().port}/openai/v1`;
process.env.LLM_MODEL = 'test-model';

const { createApp } = await import('../src/http/app.js');
const { migrate, query } = await import('../src/db/index.js');
const { createUser, issueToken } = await import('../src/services/accounts.js');
const { payloadProblem, stripPayload, stripRepeatedList, cardsLeadIn } = await import('../src/agent/grounding.js');

await migrate();
{
  const { rows } = await query('SELECT COUNT(*) AS n FROM restaurants');
  if (!Number(rows[0]?.n ?? 0)) {
    const run = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: { ...process.env }, encoding: 'utf8' });
    assert.equal(run.status, 0, `seed failed: ${run.stderr}`);
  }
}

const app = createApp().listen(0);
const base = `http://127.0.0.1:${app.address().port}`;
test.after(() => { app.close(); fake.close(); });

async function user() {
  const u = await createUser({
    email: `payload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@twiggy.test`,
    diet: 'veg',
    allergens: [],
    city: 'Bengaluru',
    address_line: '7 Test Lane, Bengaluru',
  });
  const token = await issueToken(u.id, { kind: 'session', ttlDays: 1 });
  return token.token;
}

async function chat(token, text) {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, history: [] }),
  });
  const raw = await res.text();
  const events = raw.split('\n\n').map((c) => c.replace(/^data: /, '').trim()).filter(Boolean)
    .map((c) => { try { return JSON.parse(c); } catch { return null; } }).filter(Boolean);
  return events.find((e) => e.type === 'final') ?? {};
}

const isJsonish = (text) => /[{}]/.test(text) || /"[a-z_]+"\s*:/.test(text) || /```/.test(text);

/* ------------------------------------------------------------- the guard -- */

test('a reply that is the tool payload is not what the user gets', async () => {
  mode = 'echo';
  const token = await user();
  const final = await chat(token, 'give me restaurants list');
  assert.equal(final.meta?.provider, 'groq', `expected the model path, got ${JSON.stringify(final.meta)}`);
  assert.ok(!isJsonish(final.reply), `raw payload reached the user: ${final.reply.slice(0, 400)}`);
  assert.doesNotMatch(final.reply, /cheapest_matching_dish|applied_filters|sample_dishes/, 'no field names in the bubble');
  assert.match(final.reply, /[A-Z][a-z]+ \d{2}/, `the answer should still name real places, got: ${final.reply}`);
  assert.match(final.reply, /\?/, 'and ask the one question that moves the order on');
});

test('the payload is replaced, not swallowed: the card list carries the same rows', async () => {
  mode = 'echo';
  const token = await user();
  const final = await chat(token, 'give me restaurants list');
  assert.equal(final.cards?.kind, 'restaurants', `expected restaurant cards, got ${JSON.stringify(final.cards)?.slice(0, 200)}`);
  const rows = final.cards?.rows ?? [];
  assert.ok(rows.length >= 1, 'the card list must not be empty when the search returned rows');
  const row = rows[0];
  for (const field of ['name', 'cuisine', 'rating', 'eta_minutes', 'from']) {
    assert.ok(row[field] != null, `a restaurant card needs ${field}, got ${JSON.stringify(row)}`);
  }
  assert.equal(typeof row.distance_km, 'number', 'distance comes from the search row');
});

test('prose the model wrote around the payload survives; only the payload goes', async () => {
  mode = 'prose-then-payload';
  const token = await user();
  const final = await chat(token, 'give me restaurants list');
  assert.ok(!isJsonish(final.reply), `raw payload reached the user: ${final.reply.slice(0, 400)}`);
  assert.match(final.reply, /These are the places that fit/, 'the model\'s own sentence is kept');
  assert.match(final.reply, /Which one shall I open for you\?/, 'and so is its question');
});

test('a fenced json block is removed rather than printed in a code block', async () => {
  mode = 'fenced';
  const token = await user();
  const final = await chat(token, 'give me restaurants list');
  assert.ok(!isJsonish(final.reply), `a fenced payload reached the user: ${final.reply.slice(0, 400)}`);
  assert.match(final.reply, /Here you go/, 'the prose around it stays');
});

test('the guard is logged, so a model that keeps doing this is visible', async () => {
  mode = 'echo';
  const token = await user();
  await chat(token, 'give me restaurants list');
  const { rows } = await query("SELECT payload FROM events WHERE type = 'agent.raw_payload' ORDER BY created_at DESC LIMIT 1");
  assert.ok(rows.length, 'the payload echo should be recorded in the ledger');
  assert.match(String(rows[0].payload), /JSON object|fenced block|quoted keys/, 'and what shape it had');
});

/* -------------------------------------------------- the shape detector -- */

test('payloadProblem sees the shapes a payload arrives in', () => {
  assert.ok(payloadProblem('{"ok":true,"restaurants":[{"name":"Sweet Corner 85"}]}'), 'a bare object');
  assert.ok(payloadProblem('Sure:\n```json\n{"count":2}\n```'), 'a fenced block');
  assert.ok(payloadProblem('{\n  "restaurants": [\n    { "name": "Dosa Co 25" }\n  ]\n}'), 'a pretty-printed object');
  assert.ok(payloadProblem('[\n {"name": "Dosa Co 25"}\n]'), 'a bare array of objects');
  assert.equal(payloadProblem('Sweet Corner 85 does a dosa for Rs 272 and arrives in 22 minutes. Want it?'), null, 'prose is not a payload');
  assert.equal(payloadProblem('I could not find any restaurants matching that.'), null, 'a plain sentence is not a payload');
});

test('stripPayload keeps the words and drops the machine output', () => {
  const kept = stripPayload('Two good ones:\n{"restaurants":[{"name":"Dosa Co 25","rating":3.6}]}\nWhich one?');
  assert.doesNotMatch(kept, /restaurants|rating|[{}\[\]]/);
  assert.match(kept, /Two good ones/);
  assert.match(kept, /Which one\?/);
});

/* ------------------------------------------- the same list, said once, well -- */

test('a bullet list that repeats the cards is dropped; the sentences around it stay', () => {
  const cards = { kind: 'restaurants', rows: [{ name: 'Sweet Corner 85' }, { name: 'Chaat Hub 1' }] };
  const text = [
    'Here are some restaurants in Bengaluru:',
    '',
    '- **Sweet Corner 85** (South Indian, 4.6 stars, 22 min)',
    '- **Chaat Hub 1** (South Indian, 4.7 stars, 41 min)',
    '',
    'Which one would you like to see the menu for?',
  ].join('\n');
  const out = stripRepeatedList(text, cards);
  assert.match(out, /Here are some restaurants in Bengaluru\./, 'the intro is the model and stays');
  assert.match(out, /Which one would you like to see the menu for\?/, 'so is the question');
  assert.doesNotMatch(out, /Sweet Corner 85|Chaat Hub 1/, 'the names are the cards job');
  assert.match(out, /Here are some restaurants in Bengaluru\./, 'a colon with nothing under it becomes a full stop');
  assert.doesNotMatch(out, /Bengaluru:\n/, 'no dangling colon');
});

test('a list that is not the cards is left alone', () => {
  const cards = { kind: 'restaurants', rows: [{ name: 'Sweet Corner 85' }, { name: 'Chaat Hub 1' }] };
  const text = 'How it works:\n\n1. Pick a place\n2. Check the total\n3. Pay on delivery';
  assert.equal(stripRepeatedList(text, cards), text);
});

test('when the list was the whole reply, one sentence leads into the cards', () => {
  const cards = { kind: 'restaurants', rows: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] };
  assert.match(cardsLeadIn(cards), /Here are the 3 that fit/);
  assert.match(cardsLeadIn({ kind: 'dishes', rows: [{ name: 'Idli' }], restaurant: { name: 'Dosa Co 25' } }), /menu at Dosa Co 25/);
});

test('a reply that was only a list still leaves the user a sentence', async () => {
  mode = 'list-only';
  const token = await user();
  const final = await chat(token, 'give me restaurants list');
  assert.ok(final.reply.trim().length > 10, `the bubble must not be empty: ${JSON.stringify(final.reply)}`);
  assert.doesNotMatch(final.reply, /\{/, 'and must not be a payload');
  assert.ok(final.cards?.rows?.length, 'the list itself is in the cards');
});
