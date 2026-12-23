/**
 * Vercel entry point: one function answers every route.
 *
 * The app is one Express instance, and it also serves public/, so a request for
 * /api/eval/token, /mcp or the UI all land here and are routed exactly as they
 * are locally. Nothing about the application differs between local, container
 * and deployed runs except the database behind the storage port.
 */
import { createApp } from '../src/http/app.js';
import { migrate } from '../src/db/index.js';

let ready = null;

export default async function handler(req, res) {
  // Idempotent (CREATE TABLE IF NOT EXISTS), run once per cold start.
  if (!ready) ready = migrate().catch((err) => { ready = null; throw err; });
  await ready;
  return createApp()(req, res);
}
