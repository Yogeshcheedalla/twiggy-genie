/**
 * What the cart panel says about itself.
 *
 * The server already tells the client why a cart cannot be ordered - the cart
 * payload carries `warnings`, and a refused preview carries a message. The panel
 * used to drop both: it drew the items, the totals and a live-looking button, and
 * the only feedback was a four-second toast at the bottom of the page. At 09:30
 * that read as "the button does nothing", when in fact the kitchen was closed.
 *
 * These two functions are the panel's words, kept out of the DOM so they can be
 * tested without a browser.
 */

/** The lines the cart card shows above the button. */
export function cartNotices(cart) {
  const notices = [];
  for (const warning of cart?.warnings ?? []) {
    const text = String(warning ?? '').trim();
    if (text) notices.push(text);
  }
  return notices;
}

/** What to show, in the panel, when the preview or the placement was refused. */
export function placeFailureMessage(err) {
  const message = String(err?.message ?? '').trim();
  if (!message) return 'That did not go through. Nothing was ordered.';
  return `${message.replace(/\s*$/, '')} Nothing was ordered.`;
}

/**
 * The single line the panel shows: the cart's own warnings, then why the last
 * attempt was refused. Both matter, and the refusal must survive the cart refresh
 * that follows a failed place - the first version of this fix let that refresh
 * clear it, so the panel went blank again a second after the click.
 */
export function noticeText({ cartLines = [], placeFailure = '' } = {}) {
  return [...cartLines, placeFailure].map((line) => String(line ?? '').trim()).filter(Boolean).join(' ');
}

/** Quantity limits, the same ones the server enforces in add_to_cart and updateLine. */
export const QTY_MIN = 1;
export const QTY_MAX = 20;

/** The quantity one step of +/- asks the server for, clamped to the limits. */
export function stepQty(qty, delta) {
  return Math.min(QTY_MAX, Math.max(QTY_MIN, Number(qty) + Number(delta)));
}

/** Whether that step is allowed at all, so the button can be disabled rather than refused. */
export function canStep(qty, delta) {
  const next = Number(qty) + Number(delta);
  return next >= QTY_MIN && next <= QTY_MAX;
}

/**
 * A cart that has been sitting for days is not a live cart.
 *
 * The app remembers a session, so opening the link lands you in your own account -
 * not the demo one - with whatever cart you left there. His was four days old and read
 * as a fresh cart on the front page. Nothing is deleted: the panel says how old it is
 * and leaves the clear to the person whose cart it is.
 */
export const STALE_CART_HOURS = 12;

export function staleCartNotice(updatedAt, nowMs = Date.now()) {
  if (!updatedAt) return '';
  const then = new Date(updatedAt).getTime();
  if (!Number.isFinite(then)) return '';
  const hours = (nowMs - then) / 3600000;
  if (hours < STALE_CART_HOURS) return '';
  const when = new Date(then).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return `This cart was last changed on ${when}. Clear it if you want a fresh start.`;
}

/**
 * What Today's special offers once the dish is already in the cart.
 *
 * The card kept saying "Add to cart" with one Lemon Rice already in the cart, so
 * tapping it again silently made it two. The offer is now honest and still one tap:
 * the button says how many are in the cart and adds one more when tapped.
 */
export function specialButtonState(cart, dishId) {
  const line = (cart?.items ?? []).find((item) => item.dish_id === dishId);
  const qty = Number(line?.qty ?? 0);
  if (!qty) return { label: 'Add to cart', qty: 0 };
  return { label: `Add one more (${qty} in cart)`, qty };
}

/**
 * What a dish row in the chat offers.
 *
 * A dish out of the cart gets one Add. Once it is in the cart the row shows the
 * same stepper the cart panel draws, so 1 to 2 is one tap and there is no second
 * copy of the control to drift. A dish the profile refuses gets nothing to press:
 * the row already says which rule refused it.
 */
export function dishActionState({ blocked = false, qty = 0 } = {}) {
  if (blocked) return { kind: 'blocked', qty: 0 };
  const count = Number(qty) || 0;
  return count > 0 ? { kind: 'stepper', qty: count } : { kind: 'add', qty: 0 };
}
