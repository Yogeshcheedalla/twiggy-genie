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
