import { one, query, tx } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { checkDish, priceCart, parseJsonArray } from '../domain/policy.js';
import { getDish, getRestaurant, rowToDish } from './catalog.js';
import { recordViolation } from './audit.js';
import { isWithinOpenHours } from '../domain/geo.js';
import { now } from '../domain/clock.js';

export class CartError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

export async function getOpenCart(userId) {
  return one("SELECT * FROM carts WHERE user_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1", [userId]);
}

async function itemsOf(cartId) {
  const { rows } = await query('SELECT * FROM cart_items WHERE cart_id = ? ORDER BY id', [cartId]);
  return rows;
}

/** The cart as the API presents it: totals, per-line guardrail verdicts, warnings. */
export async function getCartView(userId, profile = {}) {
  const cart = await getOpenCart(userId);
  if (!cart) {
    return { cart_id: null, restaurant: null, items: [], totals: priceCart([]), empty: true, warnings: [] };
  }
  const restaurant = cart.restaurant_id ? await getRestaurant(cart.restaurant_id) : null;
  const rows = await itemsOf(cart.id);
  // One query for every dish on the cart, not one per line: on a hosted database
  // each of those is a network round trip, and a cart of six lines was six of them.
  const dishes = new Map();
  if (rows.length) {
    const { rows: dishRows } = await query(
      `SELECT * FROM dishes WHERE id IN (${rows.map(() => '?').join(',')})`,
      rows.map((r) => r.dish_id),
    );
    for (const d of dishRows) dishes.set(d.id, rowToDish(d));
  }
  const items = [];
  for (const row of rows) {
    const dish = dishes.get(row.dish_id) ?? null;
    const violations = dish ? checkDish(dish, profile) : [{ rule: 'DISH_GONE', message: 'Dish is no longer on the menu' }];
    items.push({
      line_id: row.id,
      dish_id: row.dish_id,
      name: dish?.name ?? 'Unknown dish',
      qty: Number(row.qty),
      unit_price: Number(row.unit_price),
      line_total: Number(row.unit_price) * Number(row.qty),
      veg_type: dish?.veg_type ?? null,
      spice_level: dish?.spice_level ?? null,
      note: row.note,
      blocked: violations.length > 0,
      blocked_rules: violations.map((v) => ({ rule: v.rule, message: v.message })),
    });
  }
  const totals = priceCart(items);
  const warnings = [];
  if (items.some((i) => i.blocked)) warnings.push('Some lines no longer pass the profile guardrails. Remove them before ordering.');
  if (restaurant && !(restaurant.is_open && isWithinOpenHours(restaurant.open_hours, now()))) warnings.push(`${restaurant.name} is closed right now.`);
  return {
    cart_id: cart.id,
    restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine } : null,
    items,
    totals,
    item_count: items.reduce((n, i) => n + i.qty, 0),
    empty: items.length === 0,
    warnings,
    updated_at: cart.updated_at,
  };
}

/**
 * Add a dish to the cart.
 *
 * Guardrails are applied here, in code, before anything is written. A caller that
 * ignores the warning and calls place_order still cannot get past the same checks
 * at preview and at place time - the rule is enforced three times on purpose.
 */
export async function addToCart(userId, profile, { dish_id, qty = 1, note = null }) {
  const quantity = Number(qty);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    throw new CartError('INVALID_QTY', 'qty must be a whole number between 1 and 20');
  }
  const dish = await getDish(dish_id);
  if (!dish) throw new CartError('DISH_NOT_FOUND', `No dish with id ${dish_id}. Use search_restaurants then get_menu to find valid ids.`);
  const restaurant = await getRestaurant(dish.restaurant_id);
  if (!restaurant) throw new CartError('RESTAURANT_NOT_FOUND', `Dish ${dish_id} has no restaurant`);

  const violations = checkDish(dish, profile);
  if (violations.length) {
    for (const v of violations) await recordViolation(userId, v, { dish_id, surface: 'add_to_cart' });
    throw new CartError('GUARDRAIL_BLOCKED', violations[0].message, { violations });
  }
  if (!(restaurant.is_open && isWithinOpenHours(restaurant.open_hours, now()))) {
    throw new CartError('RESTAURANT_CLOSED', `${restaurant.name} is closed right now (${restaurant.open_hours}).`);
  }

  const cart = await getOpenCart(userId);
  if (cart && cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
    const existing = await getRestaurant(cart.restaurant_id);
    throw new CartError(
      'CART_RESTAURANT_CONFLICT',
      `The cart already has items from ${existing?.name ?? cart.restaurant_id}. Twiggy delivers one restaurant per order. Clear the cart first if you want ${restaurant.name}.`,
      { cart_restaurant: { id: existing?.id, name: existing?.name }, requested_restaurant: { id: restaurant.id, name: restaurant.name } },
    );
  }

  return tx(async (q) => {
    let cartId = cart?.id;
    if (!cartId) {
      cartId = newId('crt');
      const ts = nowIso();
      await q(
        `INSERT INTO carts (id, user_id, restaurant_id, status, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?)`,
        [cartId, userId, dish.restaurant_id, ts, ts],
      );
    }
    const existingLine = await q('SELECT * FROM cart_items WHERE cart_id = ? AND dish_id = ?', [cartId, dish_id]);
    if (existingLine.rows[0]) {
      const nextQty = Math.min(20, Number(existingLine.rows[0].qty) + quantity);
      await q('UPDATE cart_items SET qty = ?, note = COALESCE(?, note) WHERE id = ?', [nextQty, note, existingLine.rows[0].id]);
    } else {
      await q('INSERT INTO cart_items (id, cart_id, dish_id, qty, unit_price, note) VALUES (?, ?, ?, ?, ?, ?)', [
        newId('citem'),
        cartId,
        dish_id,
        quantity,
        dish.price,
        note ? String(note).slice(0, 200) : null,
      ]);
    }
    await q('UPDATE carts SET updated_at = ? WHERE id = ?', [nowIso(), cartId]);
    return cartId;
  }).then(() => getCartView(userId, profile));
}

export async function updateLine(userId, profile, { dish_id, qty }) {
  const cart = await getOpenCart(userId);
  if (!cart) throw new CartError('CART_EMPTY', 'There is no open cart.');
  const quantity = Number(qty);
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 20) {
    throw new CartError('INVALID_QTY', 'qty must be a whole number between 0 and 20');
  }
  const line = await one('SELECT * FROM cart_items WHERE cart_id = ? AND dish_id = ?', [cart.id, dish_id]);
  if (!line) throw new CartError('LINE_NOT_FOUND', `${dish_id} is not in the cart.`);
  if (quantity === 0) {
    await query('DELETE FROM cart_items WHERE id = ?', [line.id]);
  } else {
    await query('UPDATE cart_items SET qty = ? WHERE id = ?', [quantity, line.id]);
  }
  await query('UPDATE carts SET updated_at = ? WHERE id = ?', [nowIso(), cart.id]);
  return getCartView(userId, profile);
}

export async function removeLine(userId, profile, { dish_id }) {
  return updateLine(userId, profile, { dish_id, qty: 0 });
}

export async function clearCart(userId, profile) {
  const cart = await getOpenCart(userId);
  if (cart) {
    await query('DELETE FROM cart_items WHERE cart_id = ?', [cart.id]);
    await query("UPDATE carts SET status = 'abandoned', updated_at = ? WHERE id = ?", [nowIso(), cart.id]);
  }
  return getCartView(userId, profile);
}

/** Stable hash of exactly what the user is about to buy. */
export function cartFingerprint(cartView) {
  const lines = [...cartView.items]
    .map((i) => ({ d: i.dish_id, q: i.qty, p: i.unit_price }))
    .sort((a, b) => (a.d < b.d ? -1 : 1));
  return JSON.stringify({ r: cartView.restaurant?.id ?? null, l: lines, t: cartView.totals.total });
}
