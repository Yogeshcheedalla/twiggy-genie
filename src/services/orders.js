import crypto from 'node:crypto';
import { one, query, tx } from '../db/index.js';
import { newId, hmac, timingSafeEqual } from '../lib/ids.js';
import { nowIso, addMinutes, minutesBetween, seededUnit } from '../lib/time.js';
import { checkDish, highValue, HIGH_VALUE_LIMIT, priceCart } from '../domain/policy.js';
import { isWithinOpenHours } from '../domain/geo.js';
import { now } from '../domain/clock.js';
import { getOpenCart, getCartView, cartFingerprint, CartError } from './cart.js';
import { getRestaurant } from './catalog.js';
import { recordEvent, recordViolation } from './audit.js';

const SECRET = process.env.APP_SECRET || 'dev-only-insecure-secret-change-me';
export const CONFIRMATION_TTL_MINUTES = 5;

/**
 * Why the confirmation id lives in code and not in the prompt.
 *
 * A prompt that says "always confirm before ordering" is a suggestion to a model.
 * A confirmation id is a capability: a random, signed, single-use, short-lived
 * record that is bound to a fingerprint of the exact cart it was issued for. The
 * only way to place an order is to present one, and it stops working the moment
 * the cart changes. An injected instruction cannot mint one, because minting
 * happens in preview_order, which only the caller can invoke on their own cart.
 */
function signConfirmation({ id, user_id, fingerprint, expires_at }) {
  return hmac(SECRET, `${id}|${user_id}|${fingerprint}|${expires_at}`);
}

function confirmationCode() {
  return `CF-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function orderCode(id) {
  return `TW-${String(id).slice(-5).toUpperCase()}`;
}

/** Re-validate every line against the profile. Used at preview and again at place. */
async function validateCartForOrder(userId, profile, cartView) {
  const problems = [];
  if (!cartView.items.length) {
    problems.push({ rule: 'CART_EMPTY', message: 'The cart is empty.' });
  }
  for (const item of cartView.items) {
    if (item.blocked) {
      for (const v of item.blocked_rules) problems.push({ ...v, dish_id: item.dish_id });
    }
  }
  const restaurant = cartView.restaurant ? await getRestaurant(cartView.restaurant.id) : null;
  if (!restaurant) problems.push({ rule: 'RESTAURANT_NOT_FOUND', message: 'That restaurant is gone.' });
  else if (!(restaurant.is_open && isWithinOpenHours(restaurant.open_hours, now()))) {
    problems.push({ rule: 'RESTAURANT_CLOSED', message: `${restaurant.name} is closed right now (${restaurant.open_hours}).` });
  }
  for (const p of problems) {
    if (p.rule !== 'CART_EMPTY') await recordViolation(userId, p, { surface: 'validate_cart' });
  }
  return { problems, restaurant };
}

/**
 * preview_order: validate, price, and mint the confirmation capability.
 * Never places anything. This is the only place a confirmation id is created.
 */
export async function previewOrder(userId, profile, { stated_budget = null } = {}) {
  const cartView = await getCartView(userId, profile);
  const { problems, restaurant } = await validateCartForOrder(userId, profile, cartView);
  if (problems.length) {
    return { ok: false, error: { code: problems[0].rule, message: problems[0].message, problems } };
  }

  const totals = cartView.totals;
  const budget = Number(stated_budget ?? profile.budget ?? 0) || null;
  if (budget && totals.total > budget) {
    const violation = { rule: 'BUDGET_EXCEEDED', severity: 'blocked', message: `Total Rs ${totals.total} is over the Rs ${budget} budget` };
    await recordViolation(userId, violation, { surface: 'preview_order' });
    return {
      ok: false,
      error: {
        code: 'BUDGET_EXCEEDED',
        message: violation.message,
        hint: 'Suggest a cheaper dish or a smaller quantity, and preview again.',
        budget,
        total: totals.total,
      },
    };
  }

  const fingerprint = cartFingerprint(cartView);
  const id = newId('cnf');
  const expires_at = addMinutes(nowIso(), CONFIRMATION_TTL_MINUTES);
  const needsAck = highValue(totals.total);
  const signature = signConfirmation({ id, user_id: userId, fingerprint, expires_at });

  await query(
    `INSERT INTO confirmations (id, user_id, cart_id, restaurant_id, fingerprint, total, requires_explicit_ack, signature, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, cartView.cart_id, restaurant.id, fingerprint, totals.total, needsAck ? 1 : 0, signature, expires_at, nowIso()],
  );
  await recordEvent(userId, 'order.previewed', { confirmation_id: id, total: totals.total, restaurant: restaurant.name }, 'agent');

  return {
    ok: true,
    confirmation_id: id,
    confirmation_code: confirmationCode(),
    expires_at,
    expires_in_seconds: CONFIRMATION_TTL_MINUTES * 60,
    restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city },
    items: cartView.items.map((i) => ({ dish_id: i.dish_id, name: i.name, qty: i.qty, unit_price: i.unit_price, line_total: i.line_total })),
    totals,
    address_line: profile.address_line,
    requires_explicit_ack: needsAck,
    warnings: needsAck
      ? [`This order is Rs ${totals.total}, above the Rs ${HIGH_VALUE_LIMIT} high-value threshold. Confirm the total with the user before placing, and pass acknowledge_high_value: true when you do.`]
      : [],
    next_step: `Show this to the user and place it with place_order(confirmation_id="${id}") only after they say yes. The id expires in ${CONFIRMATION_TTL_MINUTES} minutes and works once.`,
  };
}

/**
 * place_order: the only function that writes an order.
 *
 * Every check below is a reason the call can fail, and each failure has its own
 * code so the assistant can explain it instead of retrying blindly.
 */
export async function placeOrder(userId, profile, { confirmation_id, acknowledge_high_value = false } = {}) {
  if (!confirmation_id) {
    return { ok: false, error: { code: 'CONFIRMATION_REQUIRED', message: 'place_order needs a confirmation_id from preview_order.' } };
  }
  const confirmation = await one('SELECT * FROM confirmations WHERE id = ?', [confirmation_id]);
  if (!confirmation || confirmation.user_id !== userId) {
    return { ok: false, error: { code: 'CONFIRMATION_NOT_FOUND', message: 'That confirmation id does not exist for this user.' } };
  }
  const expected = signConfirmation({
    id: confirmation.id,
    user_id: confirmation.user_id,
    fingerprint: confirmation.fingerprint,
    expires_at: confirmation.expires_at,
  });
  if (!timingSafeEqual(expected, confirmation.signature)) {
    await recordViolation(userId, { rule: 'CONFIRMATION_FORGED', severity: 'blocked', message: 'Signature mismatch on confirmation id' });
    return { ok: false, error: { code: 'CONFIRMATION_INVALID', message: 'That confirmation id is not valid.' } };
  }
  if (confirmation.used_at) {
    return { ok: false, error: { code: 'CONFIRMATION_USED', message: 'That confirmation id has already been used. Preview the order again.' } };
  }
  if (new Date(confirmation.expires_at).getTime() <= Date.now()) {
    return { ok: false, error: { code: 'CONFIRMATION_EXPIRED', message: 'That confirmation id expired. Preview the order again to get a fresh one.' } };
  }
  if (Number(confirmation.requires_explicit_ack) === 1 && acknowledge_high_value !== true) {
    await recordViolation(userId, { rule: 'HIGH_VALUE_ACK_REQUIRED', severity: 'blocked', message: 'High-value order attempted without explicit acknowledgement' });
    return {
      ok: false,
      error: {
        code: 'HIGH_VALUE_ACK_REQUIRED',
        message: `This order is above Rs ${HIGH_VALUE_LIMIT}. Ask the user to confirm the total out loud, then call place_order again with acknowledge_high_value: true.`,
        total: confirmation.total,
      },
    };
  }

  const cartView = await getCartView(userId, profile);
  if (!cartView.cart_id || cartView.cart_id !== confirmation.cart_id) {
    return { ok: false, error: { code: 'CART_CHANGED', message: 'The cart changed after the preview. Preview the order again.' } };
  }
  if (cartFingerprint(cartView) !== confirmation.fingerprint) {
    await recordViolation(userId, { rule: 'CART_CHANGED', severity: 'blocked', message: 'Cart fingerprint mismatch at place time' });
    return { ok: false, error: { code: 'CART_CHANGED', message: 'The cart is not the one that was confirmed. Preview the order again.' } };
  }

  const { problems, restaurant } = await validateCartForOrder(userId, profile, cartView);
  if (problems.length) {
    return { ok: false, error: { code: problems[0].rule, message: problems[0].message, problems } };
  }

  const totals = cartView.totals;
  const id = newId('ord');
  const placed_at = nowIso();
  const eta = await estimateEta(restaurant, cartView);
  const plan = simulationPlan(id, eta);

  await tx(async (q) => {
    await q(
      `INSERT INTO orders (id, user_id, restaurant_id, cart_id, confirmation_id, status, subtotal, delivery_fee, taxes, total,
                           address_line, city, eta_minutes, sim_plan, placed_at)
       VALUES (?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        userId,
        restaurant.id,
        cartView.cart_id,
        confirmation.id,
        totals.subtotal,
        totals.delivery_fee,
        totals.taxes,
        totals.total,
        // The delivery address is taken from the profile, never from the request.
        // place_order has no address parameter at all, so an injected instruction
        // in restaurant data has nothing to write to.
        profile.address_line ?? null,
        profile.city ?? restaurant.city,
        eta,
        JSON.stringify(plan),
        placed_at,
      ],
    );
    for (const item of cartView.items) {
      await q(
        `INSERT INTO order_items (id, order_id, dish_id, name, qty, unit_price, line_total) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [newId('oitem'), id, item.dish_id, item.name, item.qty, item.unit_price, item.line_total],
      );
    }
    await q('UPDATE confirmations SET used_at = ?, order_id = ? WHERE id = ?', [placed_at, id, confirmation.id]);
    await q("UPDATE carts SET status = 'ordered', updated_at = ? WHERE id = ?", [placed_at, cartView.cart_id]);
  });

  await recordEvent(userId, 'order.placed', { order_id: id, total: totals.total, restaurant: restaurant.name }, 'agent');
  await learnPreference(userId, cartView);

  return {
    ok: true,
    order: {
      id,
      code: orderCode(id),
      status: 'PLACED',
      restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city },
      items: cartView.items.map((i) => ({ dish_id: i.dish_id, name: i.name, qty: i.qty, line_total: i.line_total })),
      totals,
      address_line: profile.address_line ?? null,
      eta_minutes: eta,
      placed_at,
      track_with: `track_order(order_id="${id}")`,
    },
  };
}

async function estimateEta(restaurant, cartView) {
  const { rows } = await query('SELECT prep_minutes FROM dishes WHERE id IN (' + cartView.items.map(() => '?').join(',') + ')', cartView.items.map((i) => i.dish_id));
  const slowest = rows.reduce((m, r) => Math.max(m, Number(r.prep_minutes)), 10);
  const profile = null;
  const distance = cartView.distance_km ?? 6;
  return slowest + Math.max(3, Math.round(4 + (distance / 18) * 60));
}

/**
 * The order state machine is derived from timestamps, not driven by a worker.
 *
 * PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 *
 * Each order stores the offsets it will use, with a seeded jitter so two orders
 * placed at the same moment do not tick in lockstep. Reading an order advances it.
 * That means no cron, no queue, and no background process to die - which is what
 * makes the same code work on a serverless host. The trade-off: nothing happens
 * while nobody is looking, so a "pushed" update needs the client to poll. The UI
 * does exactly that. See ARCHITECTURE.md.
 */
function simulationPlan(orderId, etaMinutes) {
  const jitter = (salt) => Math.round((seededUnit(orderId, salt) - 0.5) * 3); // -1..+1 min
  return {
    accepted_after: Math.max(1, Math.round(etaMinutes * 0.08)) + jitter('a'),
    preparing_after: Math.max(3, Math.round(etaMinutes * 0.25)) + jitter('p'),
    out_after: Math.max(6, Math.round(etaMinutes * 0.55)) + jitter('o'),
    delivered_after: etaMinutes,
  };
}

const STAGES = [
  { status: 'ACCEPTED', key: 'accepted_after', column: 'accepted_at' },
  { status: 'PREPARING', key: 'preparing_after', column: 'preparing_at' },
  { status: 'OUT_FOR_DELIVERY', key: 'out_after', column: 'out_for_delivery_at' },
  { status: 'DELIVERED', key: 'delivered_after', column: 'delivered_at' },
];

const STAGE_ORDER = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

/** Read-through the simulator: advance the stored status to wherever the clock says it is. */
export async function advanceOrder(order) {
  if (!order || order.cancelled_at) return order;
  const plan = JSON.parse(order.sim_plan || '{}');
  const elapsed = minutesBetween(order.placed_at, nowIso());
  let next = { ...order };
  for (const stage of STAGES) {
    const due = Number(plan[stage.key] ?? Infinity);
    if (elapsed >= due && !next[stage.column] && STAGE_ORDER.indexOf(next.status) < STAGE_ORDER.indexOf(stage.status)) {
      const at = addMinutes(order.placed_at, due);
      await query(`UPDATE orders SET status = ?, ${stage.column} = ? WHERE id = ?`, [stage.status, at, order.id]);
      await recordEvent(order.user_id, 'order.status', { order_id: order.id, status: stage.status }, 'simulator');
      next = { ...next, status: stage.status, [stage.column]: at };
    }
  }
  return next;
}

export async function getOrder(userId, orderId) {
  const row = await one('SELECT * FROM orders WHERE id = ? AND user_id = ?', [orderId, userId]);
  if (!row) return null;
  const advanced = await advanceOrder(row);
  const { rows: items } = await query('SELECT * FROM order_items WHERE order_id = ?', [orderId]);
  // The account list says which kitchen the order came from; the order row only
  // carries its id.
  const restaurant = await one('SELECT name FROM restaurants WHERE id = ?', [advanced.restaurant_id]);
  const plan = JSON.parse(advanced.sim_plan || '{}');
  const elapsed = minutesBetween(advanced.placed_at, nowIso());
  return {
    id: advanced.id,
    code: orderCode(advanced.id),
    status: advanced.cancelled_at ? 'CANCELLED' : advanced.status,
    restaurant_id: advanced.restaurant_id,
    restaurant: { id: advanced.restaurant_id, name: restaurant?.name ?? null },
    items: items.map((i) => ({ dish_id: i.dish_id, name: i.name, qty: Number(i.qty), unit_price: Number(i.unit_price), line_total: Number(i.line_total) })),
    totals: { subtotal: Number(advanced.subtotal), delivery_fee: Number(advanced.delivery_fee), taxes: Number(advanced.taxes), total: Number(advanced.total) },
    address_line: advanced.address_line,
    city: advanced.city,
    eta_minutes: Number(advanced.eta_minutes),
    minutes_since_placed: elapsed,
    minutes_to_delivery: Math.max(0, Number(plan.delivered_after ?? advanced.eta_minutes) - elapsed),
    placed_at: advanced.placed_at,
    cancelled_at: advanced.cancelled_at,
    cancel_reason: advanced.cancel_reason,
    timeline: STAGE_ORDER.map((status) => ({
      status,
      at: status === 'PLACED' ? advanced.placed_at : advanced[`${status.toLowerCase()}_at`] ?? null,
      done: status === 'PLACED' ? true : Boolean(advanced[`${status.toLowerCase()}_at`]),
    })),
  };
}

export async function trackOrder(userId, { order_id = null } = {}) {
  if (order_id) {
    const order = await getOrder(userId, order_id);
    if (!order) return { ok: false, error: { code: 'ORDER_NOT_FOUND', message: `No order ${order_id} for this user.` } };
    return { ok: true, order };
  }
  const { rows } = await query('SELECT id FROM orders WHERE user_id = ? ORDER BY placed_at DESC LIMIT 1', [userId]);
  if (!rows[0]) return { ok: false, error: { code: 'NO_ORDERS', message: 'This user has not placed an order yet.' } };
  const order = await getOrder(userId, rows[0].id);
  return { ok: true, order };
}

export async function cancelOrder(userId, { order_id, reason = null } = {}) {
  const order = await getOrder(userId, order_id);
  if (!order) return { ok: false, error: { code: 'ORDER_NOT_FOUND', message: `No order ${order_id} for this user.` } };
  if (order.status === 'CANCELLED') return { ok: false, error: { code: 'ALREADY_CANCELLED', message: 'That order is already cancelled.' } };
  if (['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status)) {
    return { ok: false, error: { code: 'TOO_LATE_TO_CANCEL', message: `The order is already ${order.status.replaceAll('_', ' ').toLowerCase()} and cannot be cancelled.` } };
  }
  await query('UPDATE orders SET status = ?, cancelled_at = ?, cancel_reason = ? WHERE id = ? AND user_id = ?', [
    'CANCELLED',
    nowIso(),
    reason ? String(reason).slice(0, 200) : null,
    order_id,
    userId,
  ]);
  await recordEvent(userId, 'order.cancelled', { order_id, reason }, 'agent');
  return { ok: true, order: await getOrder(userId, order_id) };
}

export async function listOrders(userId, limit = 10) {
  const { rows } = await query('SELECT id FROM orders WHERE user_id = ? ORDER BY placed_at DESC LIMIT ?', [userId, Number(limit)]);
  const out = [];
  for (const r of rows) out.push(await getOrder(userId, r.id));
  return out;
}

/* --------------------------------------------------- preference memory (G2) */

async function learnPreference(userId, cartView) {
  const row = await one('SELECT * FROM prefs WHERE user_id = ?', [userId]);
  const current = row ? JSON.parse(row.learned || '{}') : {};
  const cuisines = { ...(current.cuisines ?? {}) };
  const dishes = { ...(current.dishes ?? {}) };
  for (const item of cartView.items) {
    dishes[item.dish_id] = { name: item.name, count: (dishes[item.dish_id]?.count ?? 0) + item.qty };
  }
  const restaurant = cartView.restaurant;
  if (restaurant?.cuisine) cuisines[restaurant.cuisine] = (cuisines[restaurant.cuisine] ?? 0) + 1;
  const learned = { cuisines, dishes, orders: (current.orders ?? 0) + 1, updated_at: nowIso() };
  if (row) await query('UPDATE prefs SET learned = ?, updated_at = ? WHERE user_id = ?', [JSON.stringify(learned), nowIso(), userId]);
  else await query('INSERT INTO prefs (user_id, learned, updated_at) VALUES (?, ?, ?)', [userId, JSON.stringify(learned), nowIso()]);
}

export async function getPreferences(userId) {
  const row = await one('SELECT * FROM prefs WHERE user_id = ?', [userId]);
  if (!row) return { orders: 0, cuisines: {}, top_dishes: [] };
  const learned = JSON.parse(row.learned || '{}');
  const top = Object.entries(learned.dishes ?? {})
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 3)
    .map(([id, v]) => ({ dish_id: id, name: v.name, times_ordered: v.count }));
  const topCuisine = Object.entries(learned.cuisines ?? {}).sort((a, b) => b[1] - a[1])[0];
  return { orders: learned.orders ?? 0, cuisines: learned.cuisines ?? {}, favourite_cuisine: topCuisine?.[0] ?? null, top_dishes: top };
}
