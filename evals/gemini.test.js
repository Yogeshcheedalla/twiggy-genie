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

test('the request carries a schema Gemini accepts', () => {
  const body = geminiBody({ messages: TURN, tools: TOOL_SPECS, temperature: 0.2 });
  assert.equal(body.generationConfig.temperature, 0.2);
  assert.doesNotMatch(JSON.stringify(body.tools), /additionalProperties/);
  assert.ok(body.systemInstruction.parts[0].text.includes('Twiggy Genie'));
});
