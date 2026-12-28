/**
 * The eval harness cleans up after itself.
 *
 * Every graded intent creates a throwaway account (`eval-<hex>@twiggy.test`) with a
 * cart, an order history and an event log. Nothing ever deleted them, so the live
 * database accumulated hundreds of accounts nobody would ever sign into. The app now
 * prunes the stale ones itself, on the eval path, so the harness cannot forget.
 *
 * What must not happen is the sweep reaching anything that is not an eval account:
 * the demo logins and a real user have to survive it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';

pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/eval-cleanup.db');
const seeded = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: process.env, encoding: 'utf8' });
assert.equal(seeded.status, 0, `seed failed: ${seeded.stderr}`);

const { query } = await import('../src/db/index.js');
const { createUser } = await import('../src/services/accounts.js');
const { pruneEvalUsers, EVAL_EMAIL_LIKE, EVAL_KEEP_HOURS } = await import('../src/services/accounts.js');

const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

async function makeUser(email, createdAt, isEval = true) {
  const user = await createUser({ email, name: 'T', diet: 'veg', allergens: [], city: 'Bengaluru', address_line: '1 Test', isEval });
  await query('UPDATE users SET created_at = ? WHERE id = ?', [createdAt, user.id]);
  await query('UPDATE profiles SET created_at = ? WHERE user_id = ?', [createdAt, user.id]);
  return user;
}

test('the sweep is scoped to eval accounts and leaves the demos alone', async () => {
  const stale = await makeUser(`eval-stale${Date.now()}@twiggy.test`, hoursAgo(EVAL_KEEP_HOURS + 1));
  const fresh = await makeUser(`eval-fresh${Date.now()}@twiggy.test`, hoursAgo(1));
  // The seeded demo account is the one that must survive, whatever its age.
  const demo = (await query('SELECT id FROM users WHERE email = ?', ['veg@twiggy.test'])).rows[0];
  await query('UPDATE users SET created_at = ? WHERE id = ?', [hoursAgo(500), demo.id]);

  const removed = await pruneEvalUsers();
  assert.ok(removed >= 1, 'the stale account is gone');

  const left = async (id) => Number((await query('SELECT COUNT(*) AS n FROM users WHERE id = ?', [id])).rows[0].n);
  assert.equal(await left(stale.id), 0, 'the stale eval account is deleted');
  assert.equal(await left(fresh.id), 1, 'a fresh eval account is kept: it may be a run in flight');
  assert.equal(await left(demo.id), 1, 'the demo account is untouched, whatever its age');

  const profiles = await query('SELECT COUNT(*) AS n FROM profiles WHERE user_id = ?', [stale.id]);
  assert.equal(Number(profiles.rows[0].n), 0, 'and its profile goes with it');
});

test('the pattern can only match eval accounts', () => {
  assert.match('eval-abc123@twiggy.test', new RegExp(EVAL_EMAIL_LIKE.replace('%', '.*')));
  assert.doesNotMatch('veg@twiggy.test', new RegExp(EVAL_EMAIL_LIKE.replace('%', '.*')));
  assert.doesNotMatch('cheedallayogesh05@gmail.com', new RegExp(EVAL_EMAIL_LIKE.replace('%', '.*')));
  assert.doesNotMatch('someone@eval-example.com', new RegExp(EVAL_EMAIL_LIKE.replace('%', '.*')));
});
