/**
 * The cart panel's own words.
 *
 * On the morning of the walkthrough the cart showed 2 x Peanut Chikki, a total of
 * Rs 239 and an orange "Preview & place order" button. Pressing it did nothing
 * visible, because the kitchen was closed: the preview was refused, the panel did
 * not change, and the reason lived in a four-second toast. The cart payload had
 * carried the warning all along and the panel never drew it.
 *
 * These tests pin the two sentences that make a refusal visible where the user is
 * looking, without a browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cartNotices, placeFailureMessage, noticeText, staleCartNotice, specialButtonState } from '../public/cart-view.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('a cart whose restaurant is closed says so in the panel', () => {
  const cart = {
    items: [{ dish_id: 'd1', name: 'Peanut Chikki (Regular)', qty: 2, unit_price: 100, line_total: 200 }],
    totals: { subtotal: 200, delivery_fee: 29, taxes: 10, total: 239 },
    warnings: ['Sweet Corner 85 is closed right now.'],
  };
  assert.deepEqual(cartNotices(cart), ['Sweet Corner 85 is closed right now.']);
});

test('a clean cart adds no line', () => {
  assert.deepEqual(cartNotices({ items: [], warnings: [] }), []);
  assert.deepEqual(cartNotices(null), []);
  assert.deepEqual(cartNotices({ items: [], warnings: ['', '   '] }), []);
});

test('a refused place keeps the reason on screen and says nothing was ordered', () => {
  const message = 'Sweet Corner 85 is closed right now (10:00-23:00).';
  const shown = placeFailureMessage(new Error(message));
  assert.match(shown, /closed right now \(10:00-23:00\)/);
  assert.match(shown, /Nothing was ordered\./);
});

test('a failure with no message still says something true', () => {
  const shown = placeFailureMessage(new Error(''));
  assert.match(shown, /Nothing was ordered/);
  assert.ok(shown.trim().length > 10);
});

test('a refusal survives the cart refresh that follows it', () => {
  // The first version of this fix set the line and then a refreshCart() in the
  // finally block cleared it, so the panel went blank a second after the click.
  const failure = placeFailureMessage(new Error('Sweet Corner 85 is closed right now (10:00-23:00).'));
  assert.match(noticeText({ cartLines: [], placeFailure: failure }), /Nothing was ordered/);
  assert.match(noticeText({ cartLines: ['Sweet Corner 85 is closed right now.'], placeFailure: failure }), /closed right now\.[\s\S]*Nothing was ordered/);
  assert.equal(noticeText({ cartLines: [], placeFailure: '' }), '');
});

test('the panel is wired to those words', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  assert.match(html, /id="cart-notice"/, 'the cart card has somewhere to put the line');
  assert.match(app, /cartNotices\(/, 'renderCart draws the cart warnings');
  assert.match(app, /placeFailureMessage\(/, 'a refused place writes its reason into the panel');
});

test('the cart panel speaks to the user, not to whoever built it', () => {
  // The cart card carried a note under the place button explaining that the button
  // gets a confirmation id from preview_order. That is how the code works, not
  // something the person ordering needs to read.
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  assert.doesNotMatch(html, /preview_order/, 'no tool names on the page');
  assert.doesNotMatch(html, /confirmation id/i, 'and no developer vocabulary under the place button');
});

test('a cart left for days says how old it is instead of reading as live', () => {
  const now = Date.parse('2026-12-28T10:00:00+05:30');
  assert.equal(staleCartNotice('2026-12-28T09:00:00+05:30', now), '', 'an hour old is not stale');
  const old = staleCartNotice('2026-12-24T18:17:00+05:30', now);
  assert.match(old, /last changed on 24 Dec/);
  assert.match(old, /Clear it/);
  assert.equal(staleCartNotice(null, now), '');
  assert.equal(staleCartNotice('not a date', now), '');
});

test("today's special says how many are already in the cart", () => {
  const cart = { items: [{ dish_id: 'D1', name: 'Lemon Rice (Regular)', qty: 2 }] };
  assert.deepEqual(specialButtonState({ items: [] }, 'D1'), { label: 'Add to cart', qty: 0 }, 'an empty cart still offers the dish');
  assert.equal(specialButtonState(cart, 'D1').label, 'Add one more (2 in cart)', 'and once it is in the cart the button says so');
  assert.equal(specialButtonState(cart, 'D9').label, 'Add to cart', 'a different dish is not the special');
  assert.equal(specialButtonState(null, 'D1').label, 'Add to cart', 'no cart yet is not a crash');
});
