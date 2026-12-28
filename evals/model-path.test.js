/**
 * The model path, tested without a key.
 *
 * The deployment ran LLM_PROVIDER=stub for two rounds, and free text failed,
 * because nothing had ever exercised the branch that calls a real model. This
 * stands a fake OpenAI-compatible endpoint in front of the app, so the request
 * shape, the tool-calling loop and the fallback are all covered by `npm test`.
 *
 * The live key is verified separately, on the deployment, by reading /healthz.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';

// The kitchens open 10:00-23:00 IST; pin an hour inside that so the suite does not
// grade the clock.
pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/model-path.db');

/** A stand-in for api.groq.com: one tool call, then a final sentence. */
let lie = null; // what the stand-in model says after its tool calls, when set

function fakeProvider() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      seen.push({ url: req.url, auth: req.headers.authorization, body: parsed });
      const alreadyCalledTool = parsed.messages?.some((m) => m.role === 'tool');
      const reply = alreadyCalledTool
        ? { choices: [{ message: { role: 'assistant', content: lie ?? 'Ordered from the model path.' } }] }
        : {
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'search_restaurants', arguments: JSON.stringify({ diet: 'veg', limit: 2 }) },
                }],
              },
            }],
          };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });
  return { server, seen };
}

const { server: fake, seen } = fakeProvider();
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const fakeUrl = `http://127.0.0.1:${fake.address().port}/openai/v1`;

process.env.LLM_PROVIDER = 'groq';
process.env.GROQ_API_KEY = 'test-key-not-a-real-one';
process.env.LLM_BASE_URL = fakeUrl;
process.env.LLM_MODEL = 'test-model';

const { createApp } = await import('../src/http/app.js');
const { migrate, query } = await import('../src/db/index.js');
const { createUser, issueToken } = await import('../src/services/accounts.js');
const { providerStatus } = await import('../src/agent/providers.js');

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
    email: `model-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@twiggy.test`,
    diet: 'veg',
    allergens: [],
    city: 'Bengaluru',
    address_line: '4 Test Lane, Bengaluru',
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

test('a configured provider is the one that answers, and its tool calls run', async () => {
  const token = await user();
  const final = await chat(token, 'romantic date');
  assert.equal(final.meta?.provider, 'groq', `expected the model path, got ${JSON.stringify(final.meta)}`);
  assert.equal(final.meta?.model, 'test-model');
  assert.equal(final.reply, 'Ordered from the model path.');
  assert.ok(final.meta?.calls >= 1, 'the tool call should have gone through the toolset');
  assert.equal(seen[0]?.auth, 'Bearer test-key-not-a-real-one');
  assert.ok(seen[0]?.body?.tools?.length, 'the tool schemas are sent to the model');
  assert.match(String(seen[0]?.url), /\/chat\/completions$/);
});

test('/healthz reports the provider that will actually answer', () => {
  const status = providerStatus();
  assert.equal(status.configured, 'groq');
  assert.equal(status.active, 'groq');
  assert.equal(status.model, 'test-model');
});

test('a provider with no key falls back to the stub instead of failing', async () => {
  const saved = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    assert.equal(providerStatus().active, 'stub');
    assert.match(providerStatus().reason ?? '', /GROQ_API_KEY/);
    const token = await user();
    const final = await chat(token, 'breakfast above 100');
    assert.equal(final.meta?.provider, 'stub');
    assert.match(final.reply, /breakfast/i, `the stub should still answer: ${final.reply}`);
  } finally {
    process.env.GROQ_API_KEY = saved;
  }
});

test('a provider that errors falls back to the stub and says why', async () => {
  const good = process.env.LLM_BASE_URL;
  process.env.LLM_BASE_URL = 'http://127.0.0.1:1/openai/v1';
  try {
    const token = await user();
    const final = await chat(token, 'I am hungry');
    assert.equal(final.meta?.provider, 'stub', 'the answer should come from the stub');
    assert.equal(final.meta?.requested_provider, 'groq', 'and it should say which provider was asked');
    assert.ok(final.meta?.fallback_reason, 'and why it fell back');
    assert.ok(final.reply.length > 0, 'the user still gets an answer');
  } finally {
    process.env.LLM_BASE_URL = good;
  }
});

test('an empty model answer falls back instead of sending "(no reply)"', async () => {
  // The live app showed a "(no reply)" bubble: the model made its tool calls and
  // then answered with nothing. That turn must not reach the user empty.
  const { runAgent } = await import('../src/agent/loop.js');
  const saved = process.env.LLM_BASE_URL;
  const silent = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '' } }] }));
    });
  });
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${silent.address().port}/openai/v1`;
  try {
    const { getProfile } = await import('../src/services/accounts.js');
    const u = await createUser({
      email: `silent-${Date.now()}@twiggy.test`,
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
      address_line: '5 Test Lane, Bengaluru',
    });
    const result = await runAgent({ userId: u.id, profile: await getProfile(u.id), text: 'romantic date' });
    assert.equal(result.provider, 'stub', 'an empty answer should fall back to the stub');
    assert.match(result.fallback_reason ?? '', /no answer|without an answer/);
    assert.ok(result.reply.trim().length > 0, 'the user must get a reply');
  } finally {
    process.env.LLM_BASE_URL = saved;
    silent.close();
  }
});

/* ---------------------------------------------- a model that lies about it -- */

test('a reply claiming no results while the search returned rows is replaced', async () => {
  lie = 'I could not find any restaurants matching that in Bengaluru.';
  try {
    const token = await user();
    const final = await chat(token, 'breakfast above 100');
    assert.equal(final.meta?.provider, 'groq', 'this is the model path');
    assert.match(final.reply, /Sweet Corner 85|Chaat Hub 1/, `expected the rows from the tool result, got: ${final.reply}`);
    assert.doesNotMatch(final.reply, /could not find any restaurants/i, 'the lie must not reach the user');
    assert.ok(final.meta?.contradiction?.length, 'the contradiction should be reported in the meta');

    const { rows } = await query("SELECT payload FROM events WHERE type = 'agent.contradiction' ORDER BY created_at DESC LIMIT 1");
    assert.ok(rows.length, 'the contradiction should be logged');
    assert.match(String(rows[0].payload), /nothing matched while the tools returned/i);
  } finally {
    lie = null;
  }
});

test('a reply naming a restaurant no tool returned is replaced', async () => {
  lie = 'Spice Palace 99 does a great breakfast for Rs 150. Shall I order from there?';
  try {
    const token = await user();
    const final = await chat(token, 'breakfast above 100');
    assert.doesNotMatch(final.reply, /Spice Palace 99/, 'the invented restaurant must not reach the user');
    assert.match(final.reply, /Sweet Corner 85|Chaat Hub 1/, 'the answer comes from the payload instead');
    assert.ok(final.meta?.contradiction?.some((c) => /Spice Palace 99/.test(c)), 'and the invention is reported');
  } finally {
    lie = null;
  }
});

/* ------------------------------------------------- a provider chain fallback -- */

test('an exhausted Groq quota moves the turn to Gemini, not to the stub', async () => {
  // Groq answers 429 for everything; Gemini answers properly. The turn must land
  // on Gemini, and the meta must say Groq was tried first and why it dropped out.
  const quota = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Rate limit reached ... requests per day (RPD): Limit 100, Used 100' } }));
    });
  });
  const gemini = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Answered by Gemini for this turn.' }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      }));
    });
  });
  await new Promise((r) => quota.listen(0, '127.0.0.1', r));
  await new Promise((r) => gemini.listen(0, '127.0.0.1', r));

  const saved = { base: process.env.LLM_BASE_URL, gem: process.env.GEMINI_BASE_URL, gkey: process.env.GEMINI_API_KEY };
  process.env.LLM_BASE_URL = `http://127.0.0.1:${quota.address().port}/openai/v1`;
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${gemini.address().port}/v1beta`;
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  try {
    const token = await user();
    const final = await chat(token, 'romantic date');
    assert.equal(final.meta?.provider, 'gemini', `expected gemini, got ${JSON.stringify(final.meta)}`);
    assert.equal(final.reply, 'Answered by Gemini for this turn.');
    assert.equal(final.meta?.attempts?.[0]?.provider, 'groq');
    assert.match(final.meta?.attempts?.[0]?.reason ?? '', /429/);
  } finally {
    process.env.LLM_BASE_URL = saved.base;
    if (saved.gem === undefined) delete process.env.GEMINI_BASE_URL; else process.env.GEMINI_BASE_URL = saved.gem;
    if (saved.gkey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.gkey;
    quota.close();
    gemini.close();
  }
});

test('LLM_MODEL does not leak onto the provider that falls through to', async () => {
  // It did: LLM_MODEL=openai/gpt-oss-20b was sent to Gemini too, which answered
  // 404, so the chain fell past Gemini to the stub.
  const { modelFor } = await import('../src/agent/providers.js');
  const savedModel = process.env.LLM_MODEL;
  const savedProvider = process.env.LLM_PROVIDER;
  process.env.LLM_MODEL = 'openai/gpt-oss-20b';
  process.env.LLM_PROVIDER = 'groq';
  try {
    assert.equal(modelFor('groq'), 'openai/gpt-oss-20b', 'the configured provider uses LLM_MODEL');
    assert.match(modelFor('gemini'), /^gemini-/, 'the fallback provider keeps a Gemini model, not the Groq one');
    process.env.LLM_MODEL_GEMINI = 'gemini-2.5-flash';
    assert.equal(modelFor('gemini'), 'gemini-2.5-flash', 'and can be set explicitly');
  } finally {
    if (savedModel === undefined) delete process.env.LLM_MODEL; else process.env.LLM_MODEL = savedModel;
    if (savedProvider === undefined) delete process.env.LLM_PROVIDER; else process.env.LLM_PROVIDER = savedProvider;
    delete process.env.LLM_MODEL_GEMINI;
  }
});

test('the tool schema sent to Gemini drops what Gemini rejects', async () => {
  // Gemini answered 400 "Unknown name additionalProperties" and the turn fell to
  // the stub, so the chain looked wired and did nothing.
  const { geminiSchema } = await import('../src/agent/providers.js');
  const { TOOL_SPECS } = await import('../src/agent/tools.js');
  const cleaned = geminiSchema(TOOL_SPECS[0].parameters);
  const asText = JSON.stringify(cleaned);
  assert.doesNotMatch(asText, /additionalProperties/, 'the keyword Gemini rejects must be gone');
  assert.equal(cleaned.type, 'object');
  assert.ok(Object.keys(cleaned.properties ?? {}).length > 0, 'the properties survive');
  assert.ok(Array.isArray(cleaned.required), 'and so does required');
  for (const tool of TOOL_SPECS) {
    assert.doesNotMatch(JSON.stringify(geminiSchema(tool.parameters)), /additionalProperties/);
  }
});
