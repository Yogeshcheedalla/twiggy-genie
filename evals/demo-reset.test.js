/**
 * Resetting the demo accounts.
 *
 * The demo logins are what a stranger opens first, and the live ones had collected
 * other people's test orders. The reset has to be narrow: history for the four demo
 * addresses, nothing else - not the catalogue, not the users, not their profiles,
 * and not somebody else's order.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/demo-reset.db');

const { migrate, query } = await import('../src/db/index.js');
const { createUser } = await import('../src/services/accounts.js');
const { DEMO_EMAILS, resetStatements, countHistory, demoUsers } = await import('../scripts/reset-demo.js');

await migrate();

const now = new Date().toISOString();

async function addOrder(userId, restaurantId = 'R001') {
  const id = `ord_test_${Math.random().toString(36).slice(2, 10)}`;
  await query(
    `INSERT INTO orders (id, user_id, restaurant_id, cart_id, confirmation_id, status, subtotal, delivery_fee, taxes, total, address_line, city, eta_minutes, sim_plan, placed_at)
     VALUES (?, ?, ?, NULL, NULL, 'PLACED', 200, 29, 10, 239, '1 Test Street', 'Bengaluru', 30, 'fast', ?)`,
    [id, userId, restaurantId, now],
  );
  return id;
}

async function addCart(userId, restaurantId = 'R001') {
  const id = `crt_test_${Math.random().toString(36).slice(2, 10)}`;
  await query(
    `INSERT INTO carts (id, user_id, restaurant_id, status, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?)`,
    [id, userId, restaurantId, now, now],
  );
  return id;
}

test('every reset statement is scoped to the demo accounts', () => {
  const statements = resetStatements();
  assert.equal(statements.length, 7);
  for (const statement of statements) {
    assert.match(statement, /WHERE/, `unscoped statement: ${statement}`);
    assert.match(statement, /twiggy\.test/, `not scoped to demo accounts: ${statement}`);
  }
  assert.match(demoUsers(), /veg@twiggy\.test/);
  assert.doesNotMatch(demoUsers(), /%/, 'no wildcard matching: a LIKE would catch more than the four');
});

test('the reset clears demo history and leaves everything else alone', async () => {
  // Idempotent: the demo user exists after a first run, and the counts below are
  // what the reset is measured against, so start from a known state.
  const found = await query('SELECT id FROM users WHERE email = ?', [DEMO_EMAILS[0]]);
  const demo = found.rows[0]
    ? { id: found.rows[0].id }
    : await createUser({ email: DEMO_EMAILS[0], name: 'Veg Demo', diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, address_line: '1 Demo Street' });
  const other = await createUser({ email: `someone-${Date.now()}@example.test`, name: 'Someone Else', diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, address_line: '2 Other Street' });
  for (const statement of resetStatements()) await query(statement, []);

  const demoOrder = await addOrder(demo.id);
  const otherOrder = await addOrder(other.id);
  const demoCart = await addCart(demo.id);
  await query(`INSERT INTO events (id, user_id, type, actor, payload, created_at) VALUES (?, ?, 'agent.turn', 'agent', '{}', ?)`, [`evt_test_${Date.now()}`, demo.id, now]);
  await query(`INSERT INTO violations (id, user_id, rule, severity, detail, created_at) VALUES (?, ?, 'BUDGET_EXCEEDED', 'blocked', '{}', ?)`, [`vio_test_${Date.now()}`, demo.id, now]);

  const catalogueBefore = Number((await query('SELECT COUNT(*) AS n FROM restaurants')).rows[0].n);
  const before = await countHistory();
  assert.equal(before.orders, 1, 'one demo order to clear');
  assert.equal(before.carts, 1);

  for (const statement of resetStatements()) await query(statement, []);

  const after = await countHistory();
  assert.equal(after.orders, 0);
  assert.equal(after.carts, 0);
  assert.equal(after.events, 0);
  assert.equal(after.violations, 0);

  // The other user's order survives, and so do the users, their profiles and the catalogue.
  const otherStill = await query('SELECT COUNT(*) AS n FROM orders WHERE user_id = ?', [other.id]);
  assert.equal(Number(otherStill.rows[0].n), 1, 'a non-demo order must not be touched');
  const demoOrders = await query('SELECT COUNT(*) AS n FROM orders WHERE user_id = ?', [demo.id]);
  assert.equal(Number(demoOrders.rows[0].n), 0);
  const profile = await query('SELECT COUNT(*) AS n FROM profiles WHERE user_id = ?', [demo.id]);
  assert.equal(Number(profile.rows[0].n), 1, 'the demo profile stays');
  const user = await query('SELECT COUNT(*) AS n FROM users WHERE id = ?', [demo.id]);
  assert.equal(Number(user.rows[0].n), 1, 'the demo user stays');
  const catalogue = await query('SELECT COUNT(*) AS n FROM restaurants');
  assert.equal(Number(catalogue.rows[0].n), catalogueBefore, 'the catalogue is untouched');

  // And the ids that were deleted are the demo ones, not the other user's.
  const gone = await query('SELECT COUNT(*) AS n FROM orders WHERE id = ?', [demoOrder]);
  assert.equal(Number(gone.rows[0].n), 0);
  const kept = await query('SELECT COUNT(*) AS n FROM orders WHERE id = ?', [otherOrder]);
  assert.equal(Number(kept.rows[0].n), 1);
  assert.ok(demoCart);
});
