/**
 * The live-order card, as data.
 *
 * The card is drawn from the server's order view: the status the simulator has
 * reached, the stages that are done, the minutes left and whether cancel is still
 * allowed. It used to be built inline in the DOM code, which meant the one thing
 * that actually broke - a page that never showed a newly placed order - could not
 * be tested without a browser. This keeps the rules here, where a test can hold
 * them.
 */

export const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export function orderCardState(order) {
  if (!order || !order.status) return { visible: false };
  const current = order.status === 'CANCELLED' ? 'CANCELLED' : order.status;
  const reached = STAGES.indexOf(current);
  return {
    visible: true,
    code: order.code ?? '',
    current,
    stages: STAGES.map((stage, index) => ({
      label: stage.replaceAll('_', ' ').toLowerCase(),
      done: index <= reached,
      now: stage === current,
    })),
    etaLabel: current === 'CANCELLED'
      ? 'Cancelled'
      : current === 'DELIVERED'
        ? 'Delivered'
        : `about ${order.minutes_to_delivery} min away`,
    canCancel: !['OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'].includes(current),
  };
}
