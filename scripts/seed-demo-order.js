#!/usr/bin/env node
/**
 * One past order on a demo account, seeded rather than placed.
 *
 * A judge who opens Profile should see what the feature does. A freshly seeded app
 * has no history at all, so the account view is an empty box - honest, but it shows
 * nothing. This writes one ordinary past order for the veg demo: a delivered order
 * dated a few days back, with two dishes that pass that profile's rules.
 *
 * It is a seed, not a placement: the rows are written directly, the dates are set
 * back, and nothing is charged. The catalogue, the users and their profiles are
 * untouched, and `scripts/reset-demo.js` removes it again along with everything else
 * the demo accounts accumulate.
 *
 *   node scripts/seed-demo-order.js              # whichever database is configured
 *   node scripts/seed-demo-order.js --print-sql  # the statements, for a hosted database
 */
import { query, close } from '../src/db/index.js';
import { getProfile } from '../src/services/accounts.js';
import { searchRestaurants, getMenu } from '../src/services/catalog.js';

export const DEMO_EMAIL = 'veg@twiggy.test';
export const DAYS_BACK = 3;

const lit = (value) => (value === null || value === undefined
  ? 'NULL'
  : `'${String(value).replace(/'/g, "''")}'`);

/** The order and its lines, as statements that can run anywhere. */
export function demoOrderStatements({
  orderId, userId, restaurantId, items, totals, placedAt, addressLine, city, etaMinutes = 30,
}) {
  const at = (minutes) => new Date(Date.parse(placedAt) + minutes * 60000).toISOString();
  const stage = (minutes) => lit(at(minutes));
  const lines = items.map((item, i) => `INSERT INTO order_items (id, order_id, dish_id, name, qty, unit_price, line_total) VALUES (${lit(`${orderId}-${i + 1}`)}, ${lit(orderId)}, ${lit(item.dish_id)}, ${lit(item.name)}, ${Number(item.qty)}, ${Number(item.unit_price)}, ${Number(item.line_total)});`);
  return [
    `DELETE FROM order_items WHERE order_id = ${lit(orderId)};`,
    `DELETE FROM orders WHERE id = ${lit(orderId)};`,
    `INSERT INTO orders (id, user_id, restaurant_id, cart_id, confirmation_id, status, subtotal, delivery_fee, taxes, total, address_line, city, eta_minutes, sim_plan, placed_at, accepted_at, preparing_at, out_for_delivery_at, delivered_at, cancelled_at, cancel_reason) VALUES (${lit(orderId)}, ${lit(userId)}, ${lit(restaurantId)}, NULL, NULL, 'DELIVERED', ${Number(totals.subtotal)}, ${Number(totals.delivery_fee)}, ${Number(totals.taxes)}, ${Number(totals.total)}, ${lit(addressLine)}, ${lit(city)}, ${Number(etaMinutes)}, ${lit('{}')}, ${lit(placedAt)}, ${stage(2)}, ${stage(6)}, ${stage(18)}, ${stage(28)}, NULL, NULL);`,
    ...lines,
  ];
}

/** Two dishes this profile may eat, from a kitchen in its city. */
export async function pickDemoOrder(profile) {
  const search = await searchRestaurants({ city: profile.city, profile, limit: 5 });
  for (const restaurant of search.restaurants ?? []) {
    const menu = await getMenu(restaurant.id, profile);
    const allowed = (menu?.dishes ?? []).filter((dish) => !dish.blocked).slice(0, 2);
    if (allowed.length === 2) return { restaurant, items: allowed };
  }
  return null;
}

async function main() {
  const print = process.argv.includes('--print-sql');
  const { rows } = await query('SELECT id FROM users WHERE email = ?', [DEMO_EMAIL]);
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`no ${DEMO_EMAIL} account: seed the database first`);
  const profile = await getProfile(userId);
  const picked = await pickDemoOrder(profile);
  if (!picked) throw new Error(`no restaurant in ${profile.city} has two dishes this profile allows`);

  const items = picked.items.map((dish) => ({
    dish_id: dish.id,
    name: dish.name,
    qty: 1,
    unit_price: Number(dish.price),
    line_total: Number(dish.price),
  }));
  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const deliveryFee = 29;
  const taxes = Math.round(subtotal * 0.05);
  const placedAt = new Date(Date.now() - DAYS_BACK * 86400000).toISOString();
  const statements = demoOrderStatements({
    orderId: `ord_seeded_demo_${DAYS_BACK}`,
    userId,
    restaurantId: picked.restaurant.id,
    items,
    totals: { subtotal, delivery_fee: deliveryFee, taxes, total: subtotal + deliveryFee + taxes },
    placedAt,
    addressLine: profile.address_line,
    city: profile.city,
  });

  if (print) {
    console.log(statements.join('\n'));
    return;
  }
  for (const statement of statements) await query(statement);
  console.log(`seeded one delivered order for ${DEMO_EMAIL}: ${items.map((i) => i.name).join(', ')} from ${picked.restaurant.name}, placed ${placedAt}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then(() => close()).catch(async (err) => {
    console.error(err.message);
    await close();
    process.exit(1);
  });
}
