/**
 * Every /api/* request. Vercel hands the function the original path, so the same
 * Express app that runs locally answers here, with no rewrite layer in front.
 */
import { createApp } from '../src/http/app.js';
import { migrate } from '../src/db/index.js';

let ready = null;

export default async function handler(req, res) {
  if (!ready) ready = migrate().catch((err) => { ready = null; throw err; });
  await ready;
  return createApp()(req, res);
}
