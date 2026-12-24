#!/usr/bin/env node
/**
 * The service surface, checked as a caller sees it: the eight MCP tools over
 * Streamable HTTP, and the HTTP endpoints around them, including the cases that
 * should be refused.
 *
 *   BASE=https://host node evals/surface.js
 *   node evals/surface.js                 # against http://127.0.0.1:3000
 *
 * Every row prints what was sent and what came back, pass or fail.
 */
const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const rows = [];
const add = (area, what, sent, got, pass) => {
  rows.push({ area, what, sent, got, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${area.padEnd(6)} ${what.padEnd(42)} ${String(got).slice(0, 90)}`);
};

async function evalToken(profile = {}) {
  const res = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', ...profile }),
  });
  return (await res.json()).token;
}

/** One JSON-RPC call over Streamable HTTP, returning {status, body}. */
async function rpc(token, body, { raw } = {}) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: raw ?? JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch {
    const line = text.split('\n').find((l) => l.startsWith('data: '));
    if (line) { try { parsed = JSON.parse(line.slice(6)); } catch { parsed = null; } }
  }
  return { status: res.status, body: parsed, text: text.slice(0, 200) };
}

let id = 0;
const call = (token, name, args) => rpc(token, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
// An MCP tool failure comes back as result.isError with the reason in content,
// not as a JSON-RPC error. Both shapes have to read as a failure here.
const resultOf = (r) => {
  const result = r.body?.result;
  if (result?.isError) {
    return { ok: false, error: { code: 'MCP_ERROR', message: result.content?.map((c) => c.text).join(' ') ?? 'tool error' } };
  }
  return result?.structuredContent ?? result ?? r.body?.error ?? r.body;
};

const token = await evalToken();

/* ------------------------------------------------------------------ MCP ---- */

const init = await rpc(token, { jsonrpc: '2.0', id: ++id, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'surface-check', version: '1' } } });
add('mcp', 'initialize', 'initialize', init.status + ' ' + (init.body?.result?.serverInfo?.name ?? init.body?.error?.message ?? ''), init.status === 200 && Boolean(init.body?.result));

const list = await rpc(token, { jsonrpc: '2.0', id: ++id, method: 'tools/list', params: {} });
const tools = (list.body?.result?.tools ?? []).map((t) => t.name);
add('mcp', 'tools/list', 'tools/list', `${tools.length} tools: ${tools.join(',')}`, tools.length >= 8);

const search = await call(token, 'search_restaurants', { diet: 'veg', limit: 3, min_price: 100 });
const found = resultOf(search)?.restaurants ?? [];
add('mcp', 'search_restaurants', '{diet:veg, limit:3, min_price:100}', `${found.length} rows`, found.length > 0);
const overFloor = found.every((r) => Number(r.cheapest_matching_dish) >= 100);
add('mcp', 'search_restaurants min_price floor', 'same call', found.map((r) => r.cheapest_matching_dish).join(','), overFloor);

const restaurantId = found[0]?.id;
const menu = await call(token, 'get_menu', { restaurant_id: restaurantId });
const dishes = resultOf(menu)?.dishes ?? [];
const free = dishes.filter((d) => !d.blocked);
add('mcp', 'get_menu', `{restaurant_id:${restaurantId}}`, `${dishes.length} dishes, ${free.length} allowed`, free.length > 0);

const dish = free[0];
const added = await call(token, 'add_to_cart', { dish_id: dish.id, qty: 1 });
add('mcp', 'add_to_cart', `{dish_id:${dish.id}, qty:1}`, resultOf(added)?.items?.length ?? resultOf(added)?.error?.code ?? 'no items', resultOf(added)?.ok === true);

const cart = await call(token, 'view_cart', {});
add('mcp', 'view_cart', '{}', `${resultOf(cart)?.items?.length ?? 0} lines, total ${resultOf(cart)?.totals?.total ?? '?'}`, (resultOf(cart)?.items?.length ?? 0) === 1);

const preview = await call(token, 'preview_order', {});
const confirmation = resultOf(preview)?.confirmation_id;
add('mcp', 'preview_order', '{}', confirmation ? `confirmation ${confirmation.slice(0, 12)}…` : JSON.stringify(resultOf(preview)).slice(0, 80), Boolean(confirmation));

const placed = await call(token, 'place_order', { confirmation_id: confirmation, acknowledge_high_value: true });
const orderId = resultOf(placed)?.order?.id;
add('mcp', 'place_order', '{confirmation_id}', resultOf(placed)?.order?.code ?? resultOf(placed)?.error?.code ?? '?', Boolean(orderId));

const replay = await call(token, 'place_order', { confirmation_id: confirmation, acknowledge_high_value: true });
add('mcp', 'place_order replay', 'same confirmation again', resultOf(replay)?.error?.code ?? 'accepted again', resultOf(replay)?.ok !== true);

const track = await call(token, 'track_order', { order_id: orderId });
add('mcp', 'track_order', `{order_id:${orderId?.slice(0, 8)}…}`, resultOf(track)?.order?.status ?? resultOf(track)?.error?.code ?? '?', Boolean(resultOf(track)?.order));

const cancel = await call(token, 'cancel_order', { order_id: orderId, reason: 'surface check' });
add('mcp', 'cancel_order', `{order_id, reason}`, resultOf(cancel)?.order?.status ?? resultOf(cancel)?.error?.code ?? '?', resultOf(cancel)?.ok === true);

const cancelAgain = await call(token, 'cancel_order', { order_id: orderId, reason: 'again' });
add('mcp', 'cancel_order twice', 'same order again', resultOf(cancelAgain)?.error?.code ?? 'accepted again', resultOf(cancelAgain)?.ok !== true);

const noConfirm = await call(token, 'place_order', {});
add('mcp', 'place_order without confirmation', '{}', resultOf(noConfirm)?.error?.message ?? 'accepted', resultOf(noConfirm)?.ok === false);

const malformed = await call(token, 'add_to_cart', { dish_id: dish.id, qty: 'two' });
add('mcp', 'add_to_cart malformed payload', '{qty:"two"}', resultOf(malformed)?.error?.message ?? 'accepted', resultOf(malformed)?.ok === false);

const badTool = await call(token, 'no_such_tool', {});
add('mcp', 'unknown tool', 'no_such_tool', resultOf(badTool)?.error?.code ?? 'no error', resultOf(badTool)?.ok === false);

const noToken = await rpc(null, { jsonrpc: '2.0', id: ++id, method: 'tools/list', params: {} });
add('mcp', 'missing token', 'tools/list without authorization', noToken.status, noToken.status === 401);

const badToken = await rpc('garbage-token', { jsonrpc: '2.0', id: ++id, method: 'tools/list', params: {} });
add('mcp', 'bad token', 'Bearer garbage-token', badToken.status, badToken.status === 401);

const brokenJson = await rpc(token, null, { raw: '{"jsonrpc":"2.0",' });
add('mcp', 'malformed JSON body', '{"jsonrpc":"2.0",', brokenJson.status, brokenJson.status === 400);

/* ----------------------------------------------------------------- HTTP ---- */

const health = await fetch(`${BASE}/healthz`);
const healthBody = await health.json();
add('http', 'GET /healthz', '-', `${health.status} provider ${healthBody.provider}/${healthBody.model}`, health.status === 200 && Boolean(healthBody.provider));

const noAuth = await fetch(`${BASE}/api/me`);
add('http', 'GET /api/me without token', '-', noAuth.status, noAuth.status === 401);

const badLogin = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'veg@twiggy.test', password: 'wrong-password' }) });
add('http', 'POST /api/auth/login wrong password', 'veg@twiggy.test/wrong', badLogin.status, badLogin.status === 401);

const signupBad = await fetch(`${BASE}/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'nope' }) });
add('http', 'POST /api/auth/signup missing fields', '{email only}', signupBad.status, signupBad.status === 400);

const chatNoAuth = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }) });
add('http', 'POST /api/chat without token', 'hi', chatNoAuth.status, chatNoAuth.status === 401);

const chatEmpty = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ text: '   ' }) });
add('http', 'POST /api/chat empty text', '"   "', chatEmpty.status, chatEmpty.status === 400);

const filtered = await fetch(`${BASE}/api/restaurants?min_price=200&limit=5`, { headers: { authorization: `Bearer ${token}` } });
const filteredBody = await filtered.json();
const floors = (filteredBody.restaurants ?? []).map((r) => r.cheapest_matching_dish);
add('http', 'GET /api/restaurants?min_price=200', 'min_price=200', floors.join(','), filtered.status === 200 && floors.every((p) => Number(p) >= 200));

const missing = await fetch(`${BASE}/api/does-not-exist`, { headers: { authorization: `Bearer ${token}` } });
add('http', 'GET /api/does-not-exist', '-', missing.status, missing.status === 404);

/* ---------------------------------------------------------------- table ---- */

const passed = rows.filter((r) => r.pass).length;
const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 120);
console.log(`\n${passed}/${rows.length} passed against ${BASE}`);
const fs = await import('node:fs');
const path = await import('node:path');
fs.writeFileSync(path.resolve(import.meta.dirname, 'surface-report.md'), [
  `# Surface check against ${BASE}`,
  '',
  `${passed}/${rows.length} passed`,
  '',
  '| area | what | sent | what came back | result |',
  '| --- | --- | --- | --- | --- |',
  ...rows.map((r) => `| ${r.area} | ${cell(r.what)} | ${cell(r.sent)} | ${cell(r.got)} | ${r.pass ? 'pass' : 'FAIL'} |`),
].join('\n'));
