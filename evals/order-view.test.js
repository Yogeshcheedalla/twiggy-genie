/**
 * The live-order card.
 *
 * He placed an order and the card did not move. Two things were wrong and both
 * were in the browser: the poll skipped every refresh while the card was hidden,
 * so an order placed through the chat (the main path) never appeared until a
 * reload, and a failed refresh was swallowed, leaving a stale card with no sign
 * that anything had gone wrong. The server side is fine: /api/orders and
 * track_order both advance PLACED -> ACCEPTED -> PREPARING -> DELIVERED as the
 * minutes pass.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { orderCardState } from '../public/order-view.js';

const ROOT = path.resolve(import.meta.dirname, '..');

const order = (over) => ({ code: 'TW-NSRK7', status: 'PLACED', minutes_to_delivery: 39, ...over });

test('a fresh order shows PLACED and the minutes left', () => {
  const state = orderCardState(order());
  assert.equal(state.visible, true);
  assert.equal(state.current, 'PLACED');
  assert.deepEqual(state.stages.map((s) => s.done), [true, false, false, false, false]);
  assert.equal(state.stages[0].now, true);
  assert.equal(state.etaLabel, 'about 39 min away');
  assert.equal(state.canCancel, true);
});

test('a preparing order marks every stage up to PREPARING, and only that one as now', () => {
  const state = orderCardState(order({ status: 'PREPARING', minutes_to_delivery: 27 }));
  assert.deepEqual(state.stages.map((s) => s.done), [true, true, true, false, false]);
  assert.deepEqual(state.stages.map((s) => s.now), [false, false, true, false, false]);
  assert.equal(state.etaLabel, 'about 27 min away');
});

test('out for delivery cannot be cancelled, delivered says so', () => {
  assert.equal(orderCardState(order({ status: 'OUT_FOR_DELIVERY' })).canCancel, false);
  const delivered = orderCardState(order({ status: 'DELIVERED', minutes_to_delivery: 0 }));
  assert.equal(delivered.etaLabel, 'Delivered');
  assert.equal(delivered.canCancel, false);
  assert.ok(delivered.stages.every((s) => s.done));
});

test('a cancelled order is cancelled, not half-delivered', () => {
  const state = orderCardState(order({ status: 'CANCELLED' }));
  assert.equal(state.etaLabel, 'Cancelled');
  assert.equal(state.canCancel, false);
  assert.ok(state.stages.every((s) => !s.now));
});

test('no order means no card', () => {
  assert.deepEqual(orderCardState(undefined), { visible: false });
  assert.deepEqual(orderCardState({}), { visible: false });
});

test('the page refreshes the order even while the card is hidden', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const start = app.indexOf('function startPolling');
  const poll = app.slice(start, start + 700);
  assert.ok(!/contains\('hidden'\)/.test(poll), 'the refresh is not gated on the card being visible');
  assert.match(app, /refreshOrder\(\)\.catch/, 'a failed refresh is handled');
  assert.match(app, /orderCardState\(/, 'the card is drawn from the tested state');
});
