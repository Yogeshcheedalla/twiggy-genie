#!/usr/bin/env node
/**
 * End-to-end smoke test against a running server, using the official MCP client.
 * Usage: BASE=http://localhost:3000 node scripts/mcp-smoke.js
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = process.env.BASE || 'http://localhost:3000';

const tokenRes = await fetch(`${BASE}/api/eval/token`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
});
const { token } = await tokenRes.json();
console.log('eval token:', token ? 'ok' : 'MISSING');

const client = new Client({ name: 'smoke', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));

const tools = await client.listTools();
console.log('tools:', tools.tools.map((t) => t.name).join(', '));

const search = await client.callTool({ name: 'search_restaurants', arguments: { cuisine: 'Desserts', limit: 3 } });
const searchData = search.structuredContent ?? JSON.parse(search.content[0].text);
console.log('search:', searchData.restaurants?.length, 'restaurants;', searchData.restaurants?.[0]?.name);

const menu = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: searchData.restaurants[0].id } });
const menuData = menu.structuredContent ?? JSON.parse(menu.content[0].text);
const safe = menuData.dishes.find((d) => !d.blocked);
console.log('menu:', menuData.dishes.length, 'dishes,', menuData.blocked_count, 'blocked by guardrails; picking', safe.name);

const added = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: safe.id, qty: 1 } });
const addedData = added.structuredContent ?? JSON.parse(added.content[0].text);
console.log('cart:', addedData.item_count, 'items, total', addedData.totals?.total);

const preview = await client.callTool({ name: 'preview_order', arguments: {} });
const previewData = preview.structuredContent ?? JSON.parse(preview.content[0].text);
console.log('preview:', previewData.confirmation_id ?? previewData.error?.code, 'total', previewData.totals?.total);

const placed = await client.callTool({ name: 'place_order', arguments: { confirmation_id: previewData.confirmation_id, acknowledge_high_value: true } });
const placedData = placed.structuredContent ?? JSON.parse(placed.content[0].text);
console.log('place:', placedData.ok ? `${placedData.order.code} ${placedData.order.status}` : placedData.error?.code);

const replay = await client.callTool({ name: 'place_order', arguments: { confirmation_id: previewData.confirmation_id, acknowledge_high_value: true } });
const replayData = replay.structuredContent ?? JSON.parse(replay.content[0].text);
console.log('replay same confirmation:', replayData.ok ? 'WRONG - placed twice' : replayData.error.code);

const tracked = await client.callTool({ name: 'track_order', arguments: { order_id: placedData.order.id } });
const trackData = tracked.structuredContent ?? JSON.parse(tracked.content[0].text);
console.log('track:', trackData.order?.status, 'eta', trackData.order?.eta_minutes, 'min');

await client.close();
