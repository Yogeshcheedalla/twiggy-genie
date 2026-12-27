#!/usr/bin/env node
/**
 * Reset the demo accounts to a clean seeded state.
 *
 * The four demo logins are the first thing a stranger opens, and by now they carry
 * whatever every test run left behind: a delivered order from someone else's
 * session, an open cart, a trace of a conversation that was not theirs. That is
 * confusing on a live link a judge will click.
 *
 * This deletes the accumulated history for the demo accounts and nothing else. The
 * catalogue, the users and their profiles stay exactly as seeded, because the point
 * is a clean starting point, not an empty app.
 *
 *   node scripts/reset-demo.js                # whichever database is configured
 *   node scripts/reset-demo.js --print-sql    # just the statements
 *   node scripts/reset-demo.js --dry-run      # counts, deletes nothing
 */
import { query, close, dialect } from '../src/db/index.js';

export const DEMO_EMAILS = ['veg@twiggy.test', 'jain@twiggy.test', 'nonveg@twiggy.test', 'allergy@twiggy.test'];

/** The demo users, as a subquery, so every statement is scoped the same way. */
export function demoUsers(emails = DEMO_EMAILS) {
  const list = emails.map((email) => `'${String(email).replace(/'/g, "''")}'`).join(', ');
  return `SELECT id FROM users WHERE email IN (${list})`;
}

/**
 * History first, parents last: order_items before orders, cart_items before carts.
 * `prefs` is deliberately untouched - it is learned taste, part of the profile the
 * demo account is meant to demonstrate, not a record of what someone ordered.
 */
export function resetStatements(emails = DEMO_EMAILS) {
  const users = demoUsers(emails);
  return [
    `DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE user_id IN (${users}))`,
    `DELETE FROM orders WHERE user_id IN (${users})`,
    `DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id IN (${users}))`,
    `DELETE FROM carts WHERE user_id IN (${users})`,
    `DELETE FROM confirmations WHERE user_id IN (${users})`,
    `DELETE FROM events WHERE user_id IN (${users})`,
    `DELETE FROM violations WHERE user_id IN (${users})`,
  ];
}

/** What is about to be deleted, so a dry run can say it out loud. */
export async function countHistory(emails = DEMO_EMAILS) {
  const users = demoUsers(emails);
  const count = async (sql) => Number((await query(sql, [])).rows[0]?.n ?? 0);
  return {
    orders: await count(`SELECT COUNT(*) AS n FROM orders WHERE user_id IN (${users})`),
    carts: await count(`SELECT COUNT(*) AS n FROM carts WHERE user_id IN (${users})`),
    confirmations: await count(`SELECT COUNT(*) AS n FROM confirmations WHERE user_id IN (${users})`),
    events: await count(`SELECT COUNT(*) AS n FROM events WHERE user_id IN (${users})`),
    violations: await count(`SELECT COUNT(*) AS n FROM violations WHERE user_id IN (${users})`),
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--print-sql')) {
    console.log(resetStatements().join(';\n') + ';');
    return;
  }
  const before = await countHistory();
  console.log(`${dialect()}: ${JSON.stringify(before)}`);
  if (args.includes('--dry-run')) {
    console.log('dry run: nothing deleted');
    return;
  }
  for (const statement of resetStatements()) await query(statement, []);
  const after = await countHistory();
  console.log(`after: ${JSON.stringify(after)}`);
  console.log(after.orders === 0 && after.carts === 0 ? 'demo accounts are clean' : 'something is still there');
}

if (import.meta.filename === process.argv[1]) {
  await main();
  await close();
}
