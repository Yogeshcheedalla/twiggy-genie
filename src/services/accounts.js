import crypto from 'node:crypto';
import { one, query, tx } from '../db/index.js';
import { newId, newToken, sha256 } from '../lib/ids.js';
import { nowIso, isPast } from '../lib/time.js';
import { centroidFor, normaliseCity } from '../domain/geo.js';
import { normaliseProfile } from '../domain/policy.js';

const SCRYPT_KEYLEN = 64;

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  return { salt, hash: derived };
}

export function verifyPassword(password, salt, expected) {
  if (!salt || !expected) return false;
  const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  const a = Buffer.from(derived, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Create a user with a profile in one transaction. */
/* ------------------------------------------------ the eval accounts -- */

/**
 * Eval accounts are throwaway, and nothing used to delete them.
 *
 * Every graded intent asks /api/eval/token for a fresh account, which creates a user
 * with a profile, a token and whatever the turn put in a cart or an order. Nothing
 * removed them afterwards, so a few live runs left hundreds of accounts behind that
 * no one would ever sign into. The sweep runs on the eval path itself, so the harness
 * cannot forget it, and it is scoped to this one email shape: the demo logins and any
 * real account are not reachable from it.
 */
export const EVAL_EMAIL_LIKE = 'eval-%@twiggy.test';
export const EVAL_KEEP_HOURS = 12;

export async function pruneEvalUsers({ olderThanHours = EVAL_KEEP_HOURS } = {}) {
  const cutoff = new Date(Date.now() - Number(olderThanHours) * 3600000).toISOString();
  const users = `SELECT id FROM users WHERE email LIKE '${EVAL_EMAIL_LIKE}' AND created_at < '${cutoff}'`;
  const { rows } = await query(`SELECT COUNT(*) AS n FROM users WHERE email LIKE '${EVAL_EMAIL_LIKE}' AND created_at < '${cutoff}'`);
  const found = Number(rows[0]?.n ?? 0);
  if (!found) return 0;
  // Children first, parents last: the same order scripts/reset-demo.js uses.
  for (const statement of [
    `DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE user_id IN (${users}))`,
    `DELETE FROM orders WHERE user_id IN (${users})`,
    `DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id IN (${users}))`,
    `DELETE FROM carts WHERE user_id IN (${users})`,
    `DELETE FROM confirmations WHERE user_id IN (${users})`,
    `DELETE FROM events WHERE user_id IN (${users})`,
    `DELETE FROM violations WHERE user_id IN (${users})`,
    `DELETE FROM prefs WHERE user_id IN (${users})`,
    `DELETE FROM profiles WHERE user_id IN (${users})`,
    `DELETE FROM tokens WHERE user_id IN (${users})`,
    `DELETE FROM users WHERE id IN (${users})`,
  ]) await query(statement);
  return found;
}

/** Prune at most once an hour: a run asks for a token forty times. */
let lastPrune = 0;
export async function maybePruneEvalUsers() {
  if (Date.now() - lastPrune < 3600000) return 0;
  lastPrune = Date.now();
  return pruneEvalUsers();
}

export async function createUser({ email, password, name, diet, allergens, city, budget, address_line, isEval = false }) {
  const id = newId('usr');
  const ts = nowIso();
  const pw = password ? hashPassword(password) : { salt: null, hash: null };
  const profile = normaliseProfile({ diet, allergens, city, budget, address_line });
  const point = centroidFor(profile.city);
  await tx(async (q) => {
    await q(
      `INSERT INTO users (id, email, password_hash, password_salt, role, is_eval, created_at)
       VALUES (?, ?, ?, ?, 'user', ?, ?)`,
      [id, email.toLowerCase(), pw.hash, pw.salt, isEval ? 1 : 0, ts],
    );
    await q(
      `INSERT INTO profiles (user_id, name, phone, address_line, city, lat, lng, diet, allergens, budget, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        name ?? null,
        null,
        address_line ?? null,
        normaliseCity(profile.city),
        point?.lat ?? null,
        point?.lng ?? null,
        profile.diet,
        JSON.stringify(profile.allergens),
        profile.budget,
        ts,
        ts,
      ],
    );
  });
  return { id, email, profile };
}

export async function findUserByEmail(email) {
  return one('SELECT * FROM users WHERE email = ?', [String(email ?? '').toLowerCase()]);
}

export async function getProfile(userId) {
  const row = await one('SELECT * FROM profiles WHERE user_id = ?', [userId]);
  if (!row) return null;
  return {
    user_id: row.user_id,
    name: row.name,
    phone: row.phone,
    address_line: row.address_line,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: JSON.parse(row.allergens || '[]'),
    budget: row.budget,
  };
}

export async function updateProfile(userId, patch) {
  const current = await getProfile(userId);
  if (!current) return null;
  const merged = normaliseProfile({ ...current, ...patch });
  const city = patch.city !== undefined ? normaliseCity(merged.city) : current.city;
  const point = patch.city !== undefined ? centroidFor(merged.city) : { lat: current.lat, lng: current.lng };
  await query(
    `UPDATE profiles SET name = ?, address_line = ?, city = ?, lat = ?, lng = ?, diet = ?, allergens = ?, budget = ?, updated_at = ?
     WHERE user_id = ?`,
    [
      patch.name ?? current.name,
      patch.address_line ?? current.address_line,
      city,
      point?.lat ?? current.lat,
      point?.lng ?? current.lng,
      merged.diet,
      JSON.stringify(merged.allergens),
      patch.budget !== undefined ? merged.budget : current.budget,
      nowIso(),
      userId,
    ],
  );
  return getProfile(userId);
}

/**
 * Issue an API token. Only the hash is stored, so a leaked database does not hand
 * out working bearer tokens. The raw token is returned once and never persisted.
 */
export async function issueToken(userId, { kind = 'mcp', ttlDays = 30, label = null } = {}) {
  const token = newToken();
  const id = newId('tok');
  const created = nowIso();
  const expires = ttlDays ? new Date(Date.now() + ttlDays * 86400000).toISOString() : null;
  await query(
    `INSERT INTO tokens (id, user_id, token_hash, kind, label, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, sha256(token), kind, label, expires, created],
  );
  return { token, token_id: id, expires_at: expires };
}

/** Resolve a bearer token to a user. Constant work, one indexed lookup. */
export async function resolveToken(rawToken) {
  if (!rawToken) return null;
  const row = await one('SELECT * FROM tokens WHERE token_hash = ?', [sha256(rawToken)]);
  if (!row) return null;
  if (row.expires_at && isPast(row.expires_at)) return null;
  // Touching last_used_at on every request is a write round trip for no reader.
  // Once an hour is enough to spot a token that is in use.
  const stale = !row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 3600_000;
  if (stale) await query('UPDATE tokens SET last_used_at = ? WHERE id = ?', [nowIso(), row.id]);
  return { user_id: row.user_id, token_id: row.id, kind: row.kind };
}

export async function revokeToken(rawToken) {
  await query('DELETE FROM tokens WHERE token_hash = ?', [sha256(rawToken)]);
}

export function bearerFrom(headerValue) {
  if (!headerValue) return null;
  const match = String(headerValue).match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
