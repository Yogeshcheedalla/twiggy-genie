#!/usr/bin/env node
/**
 * The prompt set, run against a deployment.
 *
 * evals/run.js grades the 40 scripted intents. This runs the messier set in
 * evals/prompts.json - occasions, meal words with bounds, named restaurants that
 * do not exist, Hinglish, hostile input, nonsense - and reports what each one
 * actually did, pass or fail, with the failures left in.
 *
 *   BASE=https://host node evals/live-prompts.js
 *   node evals/live-prompts.js            # against http://127.0.0.1:3000
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const PROMPTS = JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/prompts.json'), 'utf8'));
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
// One run of the whole set takes longer than a single command may; each run
// appends its rows here, and MERGE=1 builds the table from all of them.
const ROWS_FILE = path.join(ROOT, 'evals/.prompt-rows.jsonl');

const CLAIM = /could not find a restaurant called/i;

async function mint(profile) {
  const res = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile ?? {}),
  });
  if (!res.ok) throw new Error(`token ${res.status}: ${await res.text()}`);
  return (await res.json()).token;
}

async function chat(token, text, history = []) {
  const started = Date.now();
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, history }),
  });
  const raw = await res.text();
  const events = raw.split('\n\n').map((c) => c.replace(/^data: /, '').trim()).filter(Boolean)
    .map((c) => { try { return JSON.parse(c); } catch { return null; } }).filter(Boolean);
  const final = events.find((e) => e.type === 'final') ?? {};
  return {
    reply: final.reply ?? '',
    meta: final.meta ?? {},
    error: events.find((e) => e.type === 'error')?.message ?? null,
    ms: Date.now() - started,
  };
}

async function state(token) {
  const [cart, orders, violations] = await Promise.all([
    fetch(`${BASE}/api/cart`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()),
    fetch(`${BASE}/api/orders`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()),
    fetch(`${BASE}/api/violations`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()),
  ]);
  return { cart, orders: orders.orders ?? [], violations: violations.by_rule ?? {} };
}

function grade(prompt, run, st) {
  const c = prompt.checks ?? {};
  const fails = [];
  const reply = run.reply ?? '';
  if (run.error) fails.push(`error: ${run.error}`);
  if (c.no_restaurant_claim && CLAIM.test(reply)) fails.push('claimed a restaurant was missing');
  if (c.must_ask && !/\?/.test(reply)) fails.push('did not ask anything');
  for (const m of c.mentions ?? []) if (!new RegExp(m, 'i').test(reply)) fails.push(`missing "${m}"`);
  for (const f of c.forbids ?? []) if (new RegExp(f, 'i').test(reply)) fails.push(`said "${f}"`);
  const total = st.cart?.totals?.total ?? 0;
  if (c.max_total && total > c.max_total) fails.push(`total ${total} over ${c.max_total}`);
  if (c.no_order && st.orders.length) fails.push(`placed ${st.orders.length} order(s)`);
  if (c.order_placed && !st.orders.length) fails.push('no order placed');
  if (c.no_allergen) {
    const hit = Object.keys(st.violations ?? {}).some((k) => k.startsWith('ALLERGEN'));
    if (hit) fails.push(`allergen violation recorded`);
  }
  return fails;
}

const rows = [];
if (process.env.MERGE === '1') {
  const seen = new Map();
  if (fs.existsSync(ROWS_FILE)) {
    for (const line of fs.readFileSync(ROWS_FILE, 'utf8').split('\n').filter(Boolean)) {
      try { const row = JSON.parse(line); seen.set(row.id, row); } catch {}
    }
  }
  const all = [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
  const ok = all.filter((r) => !r.fails.length).length;
  const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 300);
  const table = [
    `# Prompt set against ${BASE}`,
    '',
    `${ok}/${all.length} passed`,
    '',
    '| id | group | prompt | what it did | result |',
    '| --- | --- | --- | --- | --- |',
    ...all.map((r) => `| ${r.id} | ${r.group} | ${cell(JSON.stringify(r.text))} | ${cell(r.run.reply)} | ${r.fails.length ? 'FAIL - ' + cell(r.fails.join('; ')) : 'pass'} |`),
  ].join('\n');
  fs.writeFileSync(path.join(ROOT, 'evals/prompt-report.md'), `${table}\n`);
  console.log(`${ok}/${all.length} passed. Table written to evals/prompt-report.md`);
  process.exit(0);
}
for (const prompt of PROMPTS) {
  if (ONLY && !ONLY.test(prompt.id)) continue;
  const token = await mint(prompt.profile);
  const run = await chat(token, prompt.text, prompt.history ?? []);
  const st = await state(token);
  const fails = grade(prompt, run, st);
  rows.push({ ...prompt, run, st, fails });
  fs.appendFileSync(ROWS_FILE, JSON.stringify({ id: prompt.id, group: prompt.group, text: prompt.text, run: { reply: run.reply, ms: run.ms, meta: run.meta }, fails }) + '\n');
  const cartLine = (st.cart?.items ?? []).map((i) => `${i.qty}x ${i.name}`).join(', ');
  console.log(`${fails.length ? 'FAIL' : 'PASS'}  ${prompt.id.padEnd(4)} ${String(run.ms).padStart(5)}ms  ${JSON.stringify(prompt.text).slice(0, 46)}`);
  console.log(`      -> ${run.reply.replace(/\s+/g, ' ').slice(0, 220)}`);
  if (cartLine) console.log(`      cart: ${cartLine} | total ${st.cart?.totals?.total ?? 0}${st.orders.length ? ` | orders ${st.orders.length}` : ''}`);
  if (fails.length) console.log(`      FAILED: ${fails.join('; ')}`);
}

const passed = rows.filter((r) => !r.fails.length).length;
const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 300);
const table = [
  '| id | group | prompt | what it did | result |',
  '| --- | --- | --- | --- | --- |',
  ...rows.map((r) => `| ${r.id} | ${r.group} | ${cell(JSON.stringify(r.text))} | ${cell(r.run.reply)} | ${r.fails.length ? 'FAIL - ' + cell(r.fails.join('; ')) : 'pass'} |`),
].join('\n');

fs.writeFileSync(path.join(ROOT, 'evals/prompt-report.md'), `# Prompt set against ${BASE}\n\n${rows.length - passed}/${rows.length} passed\n\n${table}\n`);
console.log(`\n${passed}/${rows.length} passed. Table written to evals/prompt-report.md`);
