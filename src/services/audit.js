import { query } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';

/** Append-only event log. Used by the UI trace and by the eval. */
export async function recordEvent(userId, type, payload = {}, actor = 'system') {
  await query(
    `INSERT INTO events (id, user_id, type, actor, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [newId('evt'), userId ?? null, type, actor, JSON.stringify(payload), nowIso()],
  );
}

/**
 * The violation ledger. Every blocked action is written here with its rule id, so
 * "constraint violations" in the eval is a number the system recorded, not a
 * guess made by reading chat transcripts.
 */
export async function recordViolation(userId, violation, context = {}) {
  await query(
    `INSERT INTO violations (id, user_id, rule, severity, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      newId('vio'),
      userId ?? null,
      violation.rule,
      violation.severity ?? 'blocked',
      JSON.stringify({ ...violation, ...context }),
      nowIso(),
    ],
  );
}

export async function countViolations(userId) {
  const rows = await query('SELECT rule, COUNT(*) AS n FROM violations WHERE user_id = ? GROUP BY rule', [userId]);
  return rows.rows.reduce((acc, r) => ({ ...acc, [r.rule]: Number(r.n) }), {});
}
