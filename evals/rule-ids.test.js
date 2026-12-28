/**
 * Rule ids belong in the ledger, not in the sentence.
 *
 * On the live app a peanut-allergy profile got: "Peanut Chikki is blocked because it
 * contains peanuts (ALLERGEN_TAGGED)." The model had seen the id in a tool result and
 * echoed it. The id stays in the violations ledger and the events; the user-facing
 * text is cleaned before it is sent.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { stripRuleIds } from '../src/agent/grounding.js';

test('a rule id in parentheses is removed with the parentheses', () => {
  const cleaned = stripRuleIds('Peanut Chikki is blocked because it contains peanuts (ALLERGEN_TAGGED).');
  assert.equal(cleaned, 'Peanut Chikki is blocked because it contains peanuts.');
  assert.ok(!cleaned.includes('ALLERGEN_TAGGED'));
});

test('every rule id the app uses is removed, and the sentence survives', () => {
  const cases = [
    'That is over your budget (BUDGET_EXCEEDED).',
    'Chicken biryani breaks a veg diet (DIET_VEG).',
    'That is not Jain (DIET_JAIN).',
    'The kitchen is closed (RESTAURANT_CLOSED).',
    'One restaurant per order (CART_RESTAURANT_CONFLICT).',
    'The cart is empty (CART_EMPTY).',
  ];
  for (const sentence of cases) {
    const cleaned = stripRuleIds(sentence);
    assert.match(cleaned, /^[A-Z].*\.$/, `sentence should survive: ${cleaned}`);
    assert.ok(!/[A-Z]{3,}_[A-Z]/.test(cleaned), `id left behind: ${cleaned}`);
  }
});

test('ordinary text is untouched, and no ids are invented', () => {
  const plain = 'Nothing arrives in 2 minutes - the fastest is 19 minutes. Want one of those, or a later delivery?';
  assert.equal(stripRuleIds(plain), plain);
  assert.equal(stripRuleIds(''), '');
  assert.equal(stripRuleIds(null), '');
});
