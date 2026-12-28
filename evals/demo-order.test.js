/**
 * The seeded past order on the veg demo.
 *
 * The submission's Profile panel should show what the feature does, so one delivered
 * order is seeded rather than placed. These pin the two things that make that safe:
 * it is scoped to the demo account, and it is dated in the past and marked delivered,
 * so nobody reads it as a live order or a stuck cart.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { demoOrderStatements, DEMO_EMAIL, DAYS_BACK } from '../scripts/seed-demo-order.js';

const PLACED = '2026-12-25T06:30:00.000Z';
const ORDER = {
  orderId: 'ord_seeded_demo_3',
  userId: 'usr_demo_veg',
  restaurantId: 'R001',
  items: [
    { dish_id: 'D0001', name: 'Mysore Masala Dosa', qty: 1, unit_price: 343, line_total: 343 },
    { dish_id: 'D0002', name: 'Lemon Rice (Regular)', qty: 1, unit_price: 228, line_total: 228 },
  ],
  totals: { subtotal: 571, delivery_fee: 29, taxes: 29, total: 629 },
  placedAt: PLACED,
  addressLine: '12 Test Lane, Bengaluru',
  city: 'Bengaluru',
};

const sql = demoOrderStatements(ORDER).join('\n');

test('the seeded order belongs to the demo account and to a real kitchen', () => {
  assert.equal(DEMO_EMAIL, 'veg@twiggy.test');
  assert.match(sql, /usr_demo_veg/);
  assert.match(sql, /R001/);
  assert.match(sql, /Mysore Masala Dosa/);
  assert.match(sql, /Lemon Rice \(Regular\)/);
});

test('it reads as a past, delivered order, never as a live one', () => {
  assert.match(sql, /'DELIVERED'/, 'the state says delivered');
  assert.match(sql, /'2026-12-25T06:30:00.000Z'/, 'placed at the seeded time');
  assert.match(sql, /'2026-12-25T06:58:00.000Z'/, 'and delivered 28 minutes later');
  assert.doesNotMatch(sql, /'PLACED'|'ACCEPTED'|'PREPARING'|'OUT_FOR_DELIVERY'/, 'no live state anywhere');
  assert.equal(DAYS_BACK >= 2, true, 'dated back far enough to read as history');
});

test('it is idempotent: seeding twice does not stack orders', () => {
  const statements = demoOrderStatements(ORDER);
  assert.match(statements[0], /^DELETE FROM order_items WHERE order_id = /);
  assert.match(statements[1], /^DELETE FROM orders WHERE id = /);
});

test('it touches nothing but its own order', () => {
  for (const statement of demoOrderStatements(ORDER)) {
    assert.doesNotMatch(statement, /DELETE FROM (users|profiles|prefs|restaurants|dishes|carts|cart_items)\b/);
    assert.doesNotMatch(statement, /UPDATE /);
  }
});
