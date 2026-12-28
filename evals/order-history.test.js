/**
 * The account panel's order history.
 *
 * The API has always returned a user's own orders, but nothing drew them, so a past
 * order disappeared the moment it was delivered. These pin the list: what a row says,
 * what it must never say (an enum, an id, a tool name), and that the empty state is a
 * sentence rather than a blank panel.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stateLabel, historyRow, historyHtml } from '../public/order-history.js';

const ROOT = path.resolve(import.meta.dirname, '..');

const ORDER = {
  id: 'ord_1',
  status: 'DELIVERED',
  restaurant: { id: 'R001', name: 'Chaat Hub 1' },
  items: [
    { name: 'Lemon Rice (Regular)', qty: 2, line_total: 456 },
    { name: 'Medu Vada', qty: 1, line_total: 286 },
  ],
  totals: { total: 808 },
  placed_at: '2026-12-28T06:10:00.000Z',
};

test('a state is a word a person uses, not the state machine', () => {
  assert.equal(stateLabel({ status: 'DELIVERED' }), 'delivered');
  assert.equal(stateLabel({ status: 'OUT_FOR_DELIVERY' }), 'on its way');
  assert.equal(stateLabel({ status: 'PREPARING' }), 'being prepared');
  assert.equal(stateLabel({ status: 'PLACED' }), 'placed');
  assert.equal(stateLabel({ status: 'CANCELLED' }), 'cancelled');
  assert.equal(stateLabel({ status: 'DELIVERED', cancelled_at: '2026-12-28T06:30:00.000Z' }), 'cancelled');
  assert.equal(stateLabel(null), '');
});

test('a row says what was ordered, where, when and how much', () => {
  const html = historyRow(ORDER);
  assert.match(html, /Chaat Hub 1/);
  assert.match(html, /2 × Lemon Rice \(Regular\)/);
  assert.match(html, /1 × Medu Vada/);
  assert.match(html, /₹808/);
  assert.match(html, />delivered</);
  assert.match(html, /28 Dec/);
});

test('a row carries nothing internal', () => {
  const html = historyRow(ORDER);
  for (const bad of ['DELIVERED', 'ord_1', 'R001', 'confirmation', 'preview_order', 'tool call']) {
    assert.ok(!html.includes(bad), `the row must not print ${bad}: ${html}`);
  }
});

test('an account with no orders says so in words', () => {
  const html = historyHtml([]);
  assert.match(html, /No orders yet/);
  assert.doesNotMatch(html, /hrow/);
});

test('a name from the database cannot inject markup', () => {
  const html = historyRow({ ...ORDER, restaurant: { name: '<img src=x>' }, items: [{ name: '<b>x</b>', qty: 1 }] });
  assert.doesNotMatch(html, /<img|<b>/);
});

test("the panel is wired to the session's own orders", () => {
  const page = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  assert.match(page, /id="profile-card"/, 'the account panel exists');
  assert.match(page, /id="history-list"/, 'with somewhere to put the orders');
  assert.match(app, /historyHtml\(/, 'drawn from the order list');
  assert.match(app, /api\('\/api\/orders'\)/, 'from the endpoint that scopes the query to the session');
});
