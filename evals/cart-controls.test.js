/**
 * The cart's own controls.
 *
 * The panel had one control: "clear". Changing a quantity meant asking the chat, and
 * the only way to drop a line was to empty everything. These drive the server paths
 * the chat uses - PATCH /api/cart/items/:id and DELETE - and check that the numbers
 * the panel draws are the server's answer rather than the browser's arithmetic.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';
import { stepQty, canStep, QTY_MAX, noticeText, placeFailureMessage } from '../public/cart-view.js';

pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/cart-controls.db');
process.env.LLM_PROVIDER = 'stub';

const seeded = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: process.env, encoding: 'utf8' });
assert.equal(seeded.status, 0, `seed failed: ${seeded.stderr}`);

const { createApp } = await import('../src/http/app.js');
const server = createApp().listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

async function signUp() {
  const res = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `cart-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@twiggy.test`, password: 'twiggy123', name: 'Cart', diet: 'veg', allergens: [], city: 'Bengaluru', address_line: '12 Test, Bengaluru' }),
  });
  return (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
}

const call = async (cookie, p, method = 'GET', body = null) => {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

async function firstDish(cookie) {
  const list = await call(cookie, '/api/restaurants');
  const r = list.body.restaurants[0];
  const menu = await call(cookie, `/api/restaurants/${r.id}/menu`);
  const dish = (menu.body.dishes ?? []).find((d) => !d.blocked);
  return { restaurant: r, dish };
}

test('the +/- steps stay inside the server limits', () => {
  assert.equal(stepQty(1, -1), 1, 'minus at one does not go to zero');
  assert.equal(canStep(1, -1), false, 'and the button is disabled instead');
  assert.equal(stepQty(QTY_MAX, 1), QTY_MAX, 'plus at twenty does not go to twenty-one');
  assert.equal(canStep(QTY_MAX, 1), false);
  assert.equal(stepQty(2, 1), 3);
  assert.equal(canStep(2, 1), true);
});

test('a plus goes through the server and the totals are the server answer', async () => {
  const cookie = await signUp();
  const { dish } = await firstDish(cookie);
  await call(cookie, '/api/cart/items', 'POST', { dish_id: dish.id, qty: 2 });
  const patched = await call(cookie, `/api/cart/items/${dish.id}`, 'PATCH', { qty: 3 });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.items[0].qty, 3);
  assert.equal(patched.body.totals.subtotal, dish.price * 3, 'the subtotal is the server arithmetic');
  assert.equal(patched.body.totals.total, patched.body.totals.subtotal + patched.body.totals.delivery_fee + patched.body.totals.taxes);
});

test('a quantity the server refuses is refused, not silently clamped', async () => {
  const cookie = await signUp();
  const { dish } = await firstDish(cookie);
  await call(cookie, '/api/cart/items', 'POST', { dish_id: dish.id, qty: 1 });
  const tooMany = await call(cookie, `/api/cart/items/${dish.id}`, 'PATCH', { qty: 21 });
  assert.ok(tooMany.status >= 400, `expected a refusal, got ${tooMany.status}`);
  const negative = await call(cookie, `/api/cart/items/${dish.id}`, 'PATCH', { qty: -1 });
  assert.ok(negative.status >= 400, 'a negative quantity is refused');
  const after = await call(cookie, '/api/cart');
  assert.equal(after.body.items[0].qty, 1, 'and the cart did not move');
  // Zero is not a refusal on this route: the server reads it as "remove the line",
  // which is what removeLine() sends. The panel never sends 0 - minus is disabled at 1.
  const zero = await call(cookie, `/api/cart/items/${dish.id}`, 'PATCH', { qty: 0 });
  assert.equal(zero.status, 200);
  assert.deepEqual(zero.body.items, []);
});

test('a removed line is gone from the panel and from the next preview', async () => {
  const cookie = await signUp();
  const { dish } = await firstDish(cookie);
  await call(cookie, '/api/cart/items', 'POST', { dish_id: dish.id, qty: 2 });
  const removed = await call(cookie, `/api/cart/items/${dish.id}`, 'DELETE');
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.items, [], 'the line is gone from the server cart');
  const preview = await call(cookie, '/api/orders/preview', 'POST', {});
  assert.equal(preview.body.ok, false);
  assert.match(preview.body.error.message, /cart is empty/i);
});

test('a refused edit keeps its reason on the panel', async () => {
  const failure = placeFailureMessage(new Error('qty must be a whole number between 1 and 20'));
  const shown = noticeText({ cartLines: ['Sweet Corner 85 is closed right now.'], placeFailure: failure });
  assert.match(shown, /closed right now/);
  assert.match(shown, /qty must be a whole number between 1 and 20/);
  assert.match(shown, /Nothing was ordered/);
});
