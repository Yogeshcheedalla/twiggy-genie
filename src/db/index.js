/**
 * Storage port.
 *
 * One tiny interface - query(sql, params) and tx(fn) - with two adapters:
 *   - SQLite (node:sqlite) for local development, the eval run and the tests
 *   - Postgres (pg) for production
 *
 * Why this exists: the deployed app is serverless-ish, so state cannot live in
 * memory, but local development should not need a database server. Both adapters
 * run the same SQL. To keep that true we stay inside a dialect-neutral subset:
 *   - TEXT ids generated in JS (no SERIAL / AUTOINCREMENT)
 *   - ISO-8601 strings for every timestamp (no NOW(), no date types)
 *   - INTEGER 0/1 for booleans, INTEGER rupees for money
 *   - JSON stored as TEXT
 *   - '?' placeholders, rewritten to '$1..$n' for Postgres by the adapter
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * DATABASE_URL is the documented variable. POSTGRES_URL is accepted too: Neon's
 * Vercel integration injects that name, and a rotated credential has to land
 * somewhere the old value cannot shadow it. POSTGRES_URL wins when both are set.
 */
const PG_URL = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
const PG = Boolean(PG_URL);

let sqlite = null;
let pool = null;

export function dialect() {
  return PG ? 'postgres' : 'sqlite';
}

/** '?' -> '$1..$n' for Postgres. Our SQL never contains a literal '?' inside a string. */
function positional(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

async function initSqlite() {
  if (sqlite) return sqlite;
  const { DatabaseSync } = await import('node:sqlite');
  const file = process.env.SQLITE_PATH || 'data/twiggy.db';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  return sqlite;
}

async function initPool() {
  if (pool) return pool;
  const pgmod = await import('pg');
  const { Pool } = pgmod.default ?? pgmod;
  pool = new Pool({
    connectionString: PG_URL,
    max: Number(process.env.PG_POOL_MAX || 5),
    ssl: /localhost|127\.0\.0\.1/.test(PG_URL) ? undefined : { rejectUnauthorized: false },
  });
  return pool;
}

/** Run one statement. Always returns { rows, rowCount }. */
export async function query(sql, params = []) {
  if (PG) {
    const p = await initPool();
    const res = await p.query(positional(sql), params);
    return { rows: res.rows ?? [], rowCount: res.rowCount ?? (res.rows ? res.rows.length : 0) };
  }
  const db = await initSqlite();
  const trimmed = sql.trim().toLowerCase();
  const isRead = trimmed.startsWith('select') || trimmed.startsWith('with') || trimmed.includes('returning');
  const stmt = db.prepare(sql);
  if (isRead) {
    const rows = stmt.all(...params);
    return { rows, rowCount: rows.length };
  }
  const info = stmt.run(...params);
  return { rows: [], rowCount: Number(info.changes ?? 0) };
}

export async function one(sql, params = []) {
  const { rows } = await query(sql, params);
  return rows[0] ?? null;
}

/**
 * Transaction. fn receives a query function bound to the transaction, so callers
 * never have to know which adapter is underneath.
 */
export async function tx(fn) {
  if (PG) {
    const p = await initPool();
    const client = await p.connect();
    try {
      await client.query('BEGIN');
      const res = await fn(async (sql, params = []) => {
        const r = await client.query(positional(sql), params);
        return { rows: r.rows ?? [], rowCount: r.rowCount ?? 0 };
      });
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  const db = await initSqlite();
  db.exec('BEGIN IMMEDIATE');
  try {
    const res = await fn(async (sql, params = []) => {
      const stmt = db.prepare(sql);
      const trimmed = sql.trim().toLowerCase();
      if (trimmed.startsWith('select') || trimmed.startsWith('with') || trimmed.includes('returning')) {
        const rows = stmt.all(...params);
        return { rows, rowCount: rows.length };
      }
      const info = stmt.run(...params);
      return { rows: [], rowCount: Number(info.changes ?? 0) };
    });
    db.exec('COMMIT');
    return res;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Apply the schema. Idempotent. */
export async function migrate() {
  const raw = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  const sql = raw
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const statements = sql
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await query(stmt);
  }
  return statements.length;
}

export async function close() {
  if (pool) await pool.end();
  if (sqlite) sqlite.close();
  pool = null;
  sqlite = null;
}
