/** /mcp: the same app, so the MCP transport and its auth behave identically here. */
import { createApp } from '../src/http/app.js';
import { migrate } from '../src/db/index.js';

let ready = null;

export default async function handler(req, res) {
  if (!ready) ready = migrate().catch((err) => { ready = null; throw err; });
  await ready;
  return createApp()(req, res);
}
