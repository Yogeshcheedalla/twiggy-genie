/**
 * Vercel entry point.
 *
 * The whole app is one Express instance, so the serverless function is the same
 * code that runs locally and in a container. Every route, including /mcp, lands
 * here through vercel.json.
 */
import { createApp } from '../src/http/app.js';
import { migrate } from '../src/db/index.js';

let ready = null;

export default async function handler(req, res) {
  // Idempotent: CREATE TABLE IF NOT EXISTS, once per cold start.
  if (!ready) ready = migrate().catch((err) => { ready = null; throw err; });
  await ready;
  return createApp()(req, res);
}
