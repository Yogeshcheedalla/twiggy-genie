/**
 * Today's Special.
 *
 * One dish a day, derived from the date rather than stored: no cron to die, and a test
 * can pin a day and get the same dish twice. The pool is filtered by the profile before
 * anything is picked, because a special that breaks the user's diet or carries their
 * allergen would be a guardrail violation on the front page.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pinClock } from './fixed-clock.js';

pinClock();

const ROOT = path.resolve(import.meta.dirname, '..');
process.env.SQLITE_PATH = path.join(ROOT, 'data/daily-special.db');
process.env.LLM_PROVIDER = 'stub';

const seeded = spawnSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: process.env, encoding: 'utf8' });
assert.equal(seeded.status, 0, `seed failed: ${seeded.stderr}`);

const { specialDayKey, specialIndex, pickSpecial, getDailySpecial } = await import('../src/services/daily.js');
const { checkDish } = await import('../src/domain/policy.js');
const { createApp } = await import('../src/http/app.js');
const { query } = await import('../src/db/index.js');

test('the day key is the IST calendar day, not UTC', () => {
  assert.equal(specialDayKey(new Date('2026-12-28T05:00:00Z')), '2026-12-28');
  assert.equal(specialDayKey(new Date('2026-12-28T18:00:00Z')), '2026-12-28');
  assert.equal(specialDayKey(new Date('2026-12-28T19:00:00Z')), '2026-12-29');
});

test('the same day gives the same special, twice', async () => {
  const a = await getDailySpecial({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const b = await getDailySpecial({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  assert.ok(a.special, 'there is a special');
  assert.equal(a.day, b.day);
  assert.equal(a.special.dish_id, b.special.dish_id, 'stable within the day');
});

test('a different day gives a different special', () => {
  const pool = Array.from({ length: 40 }, (_, i) => ({ id: `D${i}` }));
  const picks = new Set(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01'].map((d) => pickSpecial(pool, d).id));
  assert.ok(picks.size >= 2, `the special should move across days, got ${[...picks].join(',')}`);
  assert.equal(specialIndex('2026-12-28', 40), specialIndex('2026-12-28', 40), 'and the index is deterministic');
});

test('the special never breaks the profile it is shown to', async () => {
  for (const profile of [
    { diet: 'veg', allergens: [], city: 'Bengaluru' },
    { diet: 'jain', allergens: [], city: 'Mumbai' },
    { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' },
    { diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' },
  ]) {
    const out = await getDailySpecial(profile);
    assert.ok(out.special, `a special exists for ${JSON.stringify(profile)}`);
    const { rows } = await query('SELECT * FROM dishes WHERE id = ?', [out.special.dish_id]);
    const dish = { ...rows[0], allergens: JSON.parse(rows[0].allergens || '[]') };
    assert.deepEqual(checkDish(dish, profile), [], `the special must pass the profile: ${dish.name}`);
    if (profile.allergens.includes('peanut')) assert.ok(!(dish.allergens ?? []).includes('peanut'));
  }
});

test('the route serves it with the profile applied', async () => {
  const app = createApp().listen(0);
  const base = `http://127.0.0.1:${app.address().port}`;
  const res = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `special-${Date.now()}@twiggy.test`, password: 'twiggy123', name: 'S', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', address_line: '12 Test, Bengaluru' }),
  });
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const out = await fetch(`${base}/api/special`, { headers: { cookie } }).then((r) => r.json());
  app.close();
  assert.equal(out.ok, true);
  assert.ok(out.special?.name, 'the panel has something to show');
  assert.match(out.day, /^\d{4}-\d{2}-\d{2}$/);
});
