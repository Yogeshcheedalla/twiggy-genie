/**
 * A provider that just said "out of quota" is not asked again for a few minutes.
 *
 * The chain tries groq, then gemini, then the stub. When groq is out of free quota
 * every turn still paid for the attempt: one intent in the 28 December run spent 38
 * seconds and fell to the stub planner, and the turns around it were slow for the
 * same reason. The cooldown is deliberately the safe half of that fix - it cannot
 * make a turn reach the stub sooner, because a chain that would be empty is handed
 * back whole.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GROQ_API_KEY = 'test-key';
process.env.GEMINI_API_KEY = 'test-key';
delete process.env.OPENROUTER_API_KEY;

const {
  providerChain, noteProviderFailure, coolingDown, resetQuotaCooldowns,
  QUOTA_COOLDOWN_MS, quotaFailure,
} = await import('../src/agent/providers.js');

const rateLimited = Object.assign(new Error('https://api.groq.com 429: rate limit reached'), { status: 429 });

test.beforeEach(() => resetQuotaCooldowns());

test('a quota failure is recognised, an ordinary error is not', () => {
  assert.equal(quotaFailure(rateLimited), true);
  assert.equal(quotaFailure(Object.assign(new Error('gemini 429: quota'), { status: 429 })), true);
  assert.equal(quotaFailure(new Error('https://api.groq.com 500: boom')), false);
  assert.equal(quotaFailure(Object.assign(new Error('gemini 400: bad schema'), { status: 400 })), false);
  assert.equal(quotaFailure(null), false);
});

test('after a quota failure the next provider answers first', () => {
  assert.equal(providerChain()[0], 'groq', 'groq is configured first and has a key');
  assert.equal(noteProviderFailure('groq', rateLimited), true);
  assert.equal(providerChain()[0], 'gemini', 'and the turn does not pay for groq again');
  assert.ok(!providerChain().includes('groq') || providerChain()[0] !== 'groq');
});

test('an ordinary error does not take a provider out of the chain', () => {
  assert.equal(noteProviderFailure('groq', new Error('https://api.groq.com 500: boom')), false);
  assert.equal(providerChain()[0], 'groq');
});

test('the cooldown expires', () => {
  noteProviderFailure('groq', rateLimited);
  assert.equal(coolingDown('groq'), true);
  assert.equal(coolingDown('groq', Date.now() + QUOTA_COOLDOWN_MS + 1), false, 'after the window it is tried again');
});

test('a chain where everything is cooling down is handed back whole', () => {
  noteProviderFailure('groq', rateLimited);
  noteProviderFailure('gemini', rateLimited);
  const chain = providerChain();
  assert.deepEqual(chain, ['groq', 'gemini'], 'never empty: the stub is not reached any sooner');
});
