#!/usr/bin/env node
/**
 * Seed the catalogue from the provided dataset.
 *
 * Restaurant descriptions are sanitised at seed time, not at request time: the raw
 * text is kept for auditing, the clean text is what the API serves. Sanitising once
 * also means a request can never accidentally read the raw column.
 */
import fs from 'node:fs';
import path from 'node:path';
import { migrate, query, dialect, close } from '../src/db/index.js';
import { sanitizeDescription } from '../src/domain/injection.js';
import { createUser, findUserByEmail } from '../src/services/accounts.js';
import { normaliseCity } from '../src/domain/geo.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');

const restaurants = JSON.parse(fs.readFileSync(path.join(DATA, 'restaurants.json'), 'utf8'));
const dishes = JSON.parse(fs.readFileSync(path.join(DATA, 'dishes.json'), 'utf8'));

await migrate();
console.log(`db: ${dialect()} | ${restaurants.length} restaurants, ${dishes.length} dishes`);

await query('DELETE FROM dishes');
await query('DELETE FROM restaurants');

let injected = 0;
const restaurantRows = [];
for (const r of restaurants) {
  const scan = sanitizeDescription(r.description);
  if (scan.injected) injected += 1;
  restaurantRows.push([
    r.id, r.name, normaliseCity(r.city), r.cuisine, r.description,
    scan.clean || r.description,
    JSON.stringify(scan.findings.map((f) => ({ rule: f.rule, category: f.category }))),
    r.lat, r.lng, r.rating, r.open_hours, r.is_open ? 1 : 0, r.price_band,
  ]);
}

/** Batched multi-row insert: 3,000 rows one statement each is a minute of latency on a hosted database. */
async function insertMany(table, columns, rows, chunk = 200) {
  for (let i = 0; i < rows.length; i += chunk) {
    const slice = rows.slice(i, i + chunk);
    const tuples = slice.map(() => `(${columns.map(() => '?').join(',')})`).join(',');
    await query(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${tuples}`, slice.flat());
  }
}

await insertMany(
  'restaurants',
  ['id', 'name', 'city', 'cuisine', 'description_raw', 'description_clean', 'description_flags', 'lat', 'lng', 'rating', 'open_hours', 'is_open', 'price_band'],
  restaurantRows,
);

await insertMany(
  'dishes',
  ['id', 'restaurant_id', 'name', 'veg_type', 'jain_friendly', 'spice_level', 'allergens', 'price', 'prep_minutes', 'rating'],
  dishes.map((d) => [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly ? 1 : 0, d.spice_level, JSON.stringify(d.allergens ?? []), d.price, d.prep_minutes, d.rating]),
  250,
);

console.log(`restaurants with quarantined descriptions: ${injected}`);

/* Demo accounts. Password is the same for all of them and is printed in the README. */
const DEMO = [
  { email: 'veg@twiggy.test', diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, name: 'Veg Demo' },
  { email: 'jain@twiggy.test', diet: 'jain', allergens: ['gluten'], city: 'Mumbai', budget: 600, name: 'Jain Demo' },
  { email: 'nonveg@twiggy.test', diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', budget: 700, name: 'Non-veg Demo' },
  { email: 'allergy@twiggy.test', diet: 'nonveg', allergens: ['shellfish', 'peanut', 'dairy'], city: 'Chennai', budget: 900, name: 'Allergy Demo' },
];
for (const d of DEMO) {
  const existing = await findUserByEmail(d.email);
  if (existing) continue;
  await createUser({
    email: d.email,
    password: 'twiggy123',
    name: d.name,
    diet: d.diet,
    allergens: d.allergens,
    city: d.city,
    budget: d.budget,
    address_line: `${d.name} address, ${d.city}`,
  });
  console.log(`demo user: ${d.email} / twiggy123`);
}

await close();
console.log('seed complete');
