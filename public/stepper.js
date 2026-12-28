/**
 * The one stepper.
 *
 * The cart panel drew - N + inline, and the dish rows in the chat need the same
 * control. Two copies would drift: the limits (1 to 20) and the arithmetic live in
 * cart-view.js, which the tests cover without a browser, and both callers draw the
 * same node from here.
 */
import { canStep } from './cart-view.js';

export function stepperNode(qty, { onStep = () => {} } = {}) {
  const wrap = document.createElement('span');
  wrap.className = 'stepper';
  const minus = document.createElement('button');
  minus.type = 'button';
  minus.className = 'step';
  minus.title = 'One fewer';
  minus.textContent = '-';
  minus.disabled = !canStep(qty, -1);
  minus.onclick = () => onStep(-1);
  const count = document.createElement('span');
  count.className = 'qty-num';
  count.textContent = String(qty);
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'step';
  plus.title = 'One more';
  plus.textContent = '+';
  plus.disabled = !canStep(qty, 1);
  plus.onclick = () => onStep(1);
  wrap.append(minus, count, plus);
  return wrap;
}

/** The other half of the same control: one tap adds the dish. */
export function addNode(label, { onAdd = () => {} } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'addbtn';
  button.textContent = label;
  button.onclick = () => {
    button.disabled = true;
    onAdd();
  };
  return button;
}
