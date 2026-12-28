/**
 * The account panel's order history.
 *
 * The API has always returned a user's own orders - `GET /api/orders` scopes the
 * query to the session's user - but nothing drew them, so a past order vanished the
 * moment it was delivered. This is the list: newest first, one row per order, in the
 * words a person uses. The order's state column is an enum for the state machine, not
 * for a reader, so it is translated here and nowhere else.
 *
 * Pure functions returning HTML strings, like the rest of the chat's pieces, so the
 * tests are plain node.
 */
import { escapeHtml } from './markdown.js';

const STATE_WORDS = {
  PLACED: 'placed',
  ACCEPTED: 'accepted',
  PREPARING: 'being prepared',
  OUT_FOR_DELIVERY: 'on its way',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
};

/** What the order is, in one word a person would use. */
export function stateLabel(order) {
  if (!order) return '';
  if (order.cancelled_at) return 'cancelled';
  const status = String(order.status ?? '').toUpperCase();
  if (status === 'CANCELLED') return 'cancelled';
  return STATE_WORDS[status] ?? 'placed';
}

/** "28 Dec, 11:40" - the day and the time it was placed. */
export function placedLabel(placedAt) {
  const when = new Date(placedAt);
  if (!placedAt || Number.isNaN(when.getTime())) return '';
  const day = when.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const time = when.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day}, ${time}`;
}

/** "2 × Lemon Rice (Regular), 1 × Medu Vada" */
export function itemsLabel(order) {
  const items = order?.items ?? [];
  if (!items.length) return '';
  return items.map((item) => `${Number(item.qty) || 0} × ${item.name}`).join(', ');
}

const rupees = (n) => `₹${Number(n ?? 0).toLocaleString('en-IN')}`;

/** What the panel says when this account has never ordered anything. */
export function historyEmpty() {
  return 'No orders yet. Ask Genie for something and it will show up here.';
}

/** One order, as a row in the list. */
export function historyRow(order) {
  if (!order) return '';
  const state = stateLabel(order);
  const items = itemsLabel(order);
  const when = placedLabel(order.placed_at);
  const total = order.totals?.total;
  return `<div class="hrow">
  <div class="hhead"><span class="hrest">${escapeHtml(order.restaurant?.name ?? 'Your order')}</span><span class="hstate ${escapeHtml(state.replace(/\s+/g, '-'))}">${escapeHtml(state)}</span></div>
  ${items ? `<div class="hitems">${escapeHtml(items)}</div>` : ''}
  <div class="hmeta"><span>${escapeHtml(when)}</span>${total != null ? `<span>${rupees(total)}</span>` : ''}</div>
</div>`;
}

/** The whole list, or the empty state. */
export function historyHtml(orders = []) {
  const list = (orders ?? []).filter(Boolean);
  if (!list.length) return `<div class="muted small">${historyEmpty()}</div>`;
  return `<div class="history">${list.map(historyRow).join('')}</div>`;
}
