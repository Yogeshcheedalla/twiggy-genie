/**
 * The single serverless entry point, shared by every route file under api/.
 *
 * Vercel gives each function the original request path, so one Express app can
 * answer all of them - /api/eval/token, /api/chat, /mcp - without any rewrite
 * layer in front. That keeps the local server, the container and the deployed
 * function on exactly the same routing code.
 */
import { createApp } from './http/app.js';
import { migrate } from './db/index.js';

let ready = null;

export default async function handler(req, res) {
  // Idempotent (CREATE TABLE IF NOT EXISTS), run once per cold start.
  if (!ready) ready = migrate().catch((err) => { ready = null; throw err; });
  await ready;
  return createApp()(req, res);
}
