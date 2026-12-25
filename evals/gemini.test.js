/**
 * The Gemini request, on its own.
 *
 * Two things were wrong with it and neither could be seen from the app: a tool
 * round was sent without the functionCall it was answering, and the model was
 * allowed to think, which on a large prompt ran past the 30 second ceiling and
 * dropped the turn to the stub. Both are shape problems, so they are tested as
 * shapes, against a stand-in endpoint rather than the real one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const { geminiContents, geminiBody } = await import('../src/agent/providers.js');
const { TOOL_SPECS } = await import('../src/agent/tools.js');

const TURN = [
  { role: 'system', text: 'You are Twiggy Genie.' },
  { role: 'user', text: 'breakfast above 100' },
  { role: 'assistant', text: '', tool_calls: [{ id: 'call_0', name: 'search_restaurants', arguments: { cuisine: 'South Indian', min_price: 100 } }] },
  { role: 'tool', tool_call_id: 'call_0', name: 'search_restaurants', text: '{"ok":true,"restaurants":[{"name":"Sweet Corner 85"}]}' },
  { role: 'tool', tool_call_id: 'call_1', name: 'view_cart', text: '{"ok":true,"items":[]}' },
];

test('a tool round is sent as functionCall, then functionResponse', () => {
  const contents = geminiContents(TURN);
  assert.equal(contents[0].role, 'user');
  assert.equal(contents[1].role, 'model');
  assert.equal(contents[1].parts[0].functionCall.name, 'search_restaurants');
  assert.deepEqual(contents[1].parts[0].functionCall.args, { cuisine: 'South Indian', min_price: 100 });
  assert.equal(contents[2].role, 'user');
  assert.equal(contents[2].parts[0].functionResponse.name, 'search_restaurants');
  // Two tool results in a row are one user turn, not two.
  assert.equal(contents[2].parts.length, 2);
  assert.equal(contents[2].parts[1].functionResponse.name, 'view_cart');
  assert.equal(contents.length, 3);
});

test('the system instruction is not sent as a conversation turn', () => {
  const contents = geminiContents(TURN);
  assert.ok(contents.every((c) => !String(c.parts?.[0]?.text ?? '').includes('You are Twiggy Genie')));
});

test('the request asks for no thinking budget and a schema Gemini accepts', () => {
  const body = geminiBody({ messages: TURN, tools: TOOL_SPECS, temperature: 0.2 });
  assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.equal(body.generationConfig.temperature, 0.2);
  assert.doesNotMatch(JSON.stringify(body.tools), /additionalProperties/);
  assert.ok(body.systemInstruction.parts[0].text.includes('Twiggy Genie'));
});

test('a model that rejects thinkingConfig is asked again without it', async () => {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      bodies.push(body);
      if (body.generationConfig?.thinkingConfig) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown name "thinkingConfig": Cannot find field.' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Two breakfast places, which one?' }] } }],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6 },
      }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  const saved = {
    provider: process.env.LLM_PROVIDER,
    key: process.env.GEMINI_API_KEY,
    base: process.env.GEMINI_BASE_URL,
  };
  process.env.LLM_PROVIDER = 'gemini';
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1beta`;
  try {
    const { callModel } = await import('../src/agent/providers.js');
    const reply = await callModel({ messages: TURN, tools: TOOL_SPECS, temperature: 0.2 }, 'gemini');
    assert.equal(reply.text, 'Two breakfast places, which one?');
    assert.equal(bodies.length, 2, 'one rejected request, then one accepted');
    assert.ok(bodies[0].generationConfig.thinkingConfig, 'the first attempt asks for no thinking');
    assert.equal(bodies[1].generationConfig.thinkingConfig, undefined, 'the retry drops the field');
    assert.equal(bodies[1].contents[1].parts[0].functionCall.name, 'search_restaurants', 'and keeps the tool round intact');
  } finally {
    if (saved.provider === undefined) delete process.env.LLM_PROVIDER; else process.env.LLM_PROVIDER = saved.provider;
    if (saved.key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.key;
    if (saved.base === undefined) delete process.env.GEMINI_BASE_URL; else process.env.GEMINI_BASE_URL = saved.base;
    server.close();
  }
});

test('a model id meant for one provider is never sent to another', async () => {
  const { modelFor } = await import('../src/agent/providers.js');
  const saved = { provider: process.env.LLM_PROVIDER, model: process.env.LLM_MODEL, gemini: process.env.LLM_MODEL_GEMINI };
  try {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'openai/gpt-oss-20b';
    assert.equal(modelFor('gemini'), 'gemini-3.1-flash-lite', 'a Groq id is not a Gemini model');

    process.env.LLM_PROVIDER = 'groq';
    assert.equal(modelFor('groq'), 'openai/gpt-oss-20b', 'the configured provider still gets its own id');

    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.1-flash-lite';
    assert.equal(modelFor('gemini'), 'gemini-3.1-flash-lite');

    process.env.LLM_MODEL_GEMINI = 'gemini-3.5-flash';
    assert.equal(modelFor('gemini'), 'gemini-3.5-flash', 'an explicit per-provider id wins');
  } finally {
    for (const [key, value] of Object.entries({ LLM_PROVIDER: saved.provider, LLM_MODEL: saved.model, LLM_MODEL_GEMINI: saved.gemini })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
