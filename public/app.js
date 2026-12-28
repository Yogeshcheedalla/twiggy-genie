/* Twiggy Genie UI. No framework, no build step: fetch, DOM, one SSE reader. */

import { renderMarkdown } from './markdown.js';
import { cardsHtml } from './chat-view.js';
import { cartNotices, placeFailureMessage, noticeText, stepQty, staleCartNotice, specialButtonState, dishActionState } from './cart-view.js';
import { stepperNode, addNode } from './stepper.js';
import { orderCardState } from './order-view.js';
import { historyHtml } from './order-history.js';

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

let profile = null;
let polling = null;

/**
 * The turns of this conversation, oldest first.
 *
 * The server keeps no chat memory on purpose: it is one stateless function, and a
 * per-user session table would be a second source of truth to keep in sync with
 * the cart. So the browser holds the transcript and sends the recent part back
 * with every message. Without this the agent saw only the latest line, answered
 * the opening question again, and the conversation could never get past hello.
 */
let conversation = [];
const HISTORY_TURNS = 12;

/* --------------------------------------------------------------- helpers -- */

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && data?.error) throw Object.assign(new Error(data.error.message), { code: data.error.code, data });
  return data;
}

function toast(message, ms = 4200) {
  const node = $('#toast');
  node.textContent = message;
  // A line in the chat column, not a floating card. As an overlay it landed on the
  // chips and the input on a phone, and once it moved up it landed on a dish row's
  // rule text instead. In the column it takes its own space and covers nothing.
  node.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => node.classList.add('hidden'), ms);
}

const rupees = (n) => `₹${Number(n).toLocaleString('en-IN')}`;

/* ------------------------------------------------------------------ auth -- */

function showAuth() {
  $('#boot').classList.add('hidden');
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
}

async function showApp() {
  $('#boot').classList.add('hidden');
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  await refreshProfile();
  await refreshCart();
  await refreshOrder();
  await refreshSpecial();
  if (!$('#thread').children.length) {
    greet();
  }
  startPolling();
}

function greet() {
  const hour = new Date().getHours();
  const when = hour < 11 ? 'breakfast' : hour < 16 ? 'lunch' : hour < 19 ? 'an evening snack' : 'dinner';
  const avoid = profile.allergens.length ? ` and clear of ${profile.allergens.map((a) => a.replace('_', ' ')).join(', ')}` : '';
  addMessage('assistant', `Hi ${profile.name ? profile.name.split(' ')[0] : 'there'}. It's ${when} in ${profile.city}. Tell me what you feel like - I'll keep it ${profile.diet}${avoid}.`);
}

async function refreshProfile() {
  const data = await api('/api/me');
  profile = data.profile;
  renderChips();
  renderSuggestions();
}

/** The chips under the header: city, diet, allergies, budget. */
function renderChips() {
  const chips = $('#profile-chips');
  chips.innerHTML = '';
  chips.append(el('span', 'chip', profile.city));
  chips.append(el('span', 'chip', profile.diet === 'nonveg' ? 'non-veg' : profile.diet));
  if (profile.allergens.length) chips.append(el('span', 'chip warn', `no ${profile.allergens.map((a) => a.replace('_', ' ')).join(', ')}`));
  if (profile.budget) chips.append(el('span', 'chip', `budget ${rupees(profile.budget)}`));
}

function renderSuggestions() {
  const hour = new Date().getHours();
  const ideas = hour < 11
    ? ['Something light for breakfast under 200', 'A dosa that arrives in 30 minutes', 'Jain breakfast options']
    : hour < 16
      ? ['Lunch under 300 that arrives in 30 minutes', 'A biryani for two', 'Something spicy, no peanuts']
      : ['Dinner under 400', 'A dessert under 150', 'Chinese food, allergic to soy'];
  const box = $('#suggestions');
  box.innerHTML = '';
  for (const idea of ideas) {
    const button = el('button', null, idea);
    button.type = 'button';
    button.onclick = () => {
      $('#chat-input').value = idea;
      $('#chat-form').requestSubmit();
    };
    box.append(button);
  }
}

/* ------------------------------------------------------------------ chat -- */

function addMessage(role, text) {
  const wrap = el('div', `msg ${role}`);
  wrap.append(el('div', 'who', role === 'user' ? 'You' : 'G'));
  const bubble = el('div', 'bubble');
  // The model answers in markdown. Render it for the assistant; the user's own
  // words are shown exactly as typed.
  if (role === 'assistant') {
    bubble.classList.add('md');
    bubble.innerHTML = renderMarkdown(text);
  } else {
    bubble.textContent = text;
  }
  wrap.append(bubble);
  $('#thread').append(wrap);
  $('#thread').scrollTop = $('#thread').scrollHeight;
  return bubble;
}

/**
 * The turn while it is running: one quiet line, not a card the size of the answer.
 *
 * The tool trace used to sit in its own bubble above the reply, with a JSON block
 * the same weight as the answer itself, and then as a footnote under it. It is in
 * the console now: the chat shows the answer and the rows it came from.
 */
function renderPending(trace) {
  let pending = $('#thread').querySelector('.assistant-pending');
  if (!pending) {
    pending = el('div', 'msg assistant assistant-pending');
    pending.append(el('div', 'who', 'G'));
    const say = el('div', 'say pending-body');
    pending.append(say);
    $('#thread').append(pending);
  }
  const body = pending.querySelector('.pending-body');
  body.innerHTML = '<div class="thinking">working…</div>';
  $('#thread').scrollTop = $('#thread').scrollHeight;
}

/**
 * The answer: the model's prose, then the rows the tools actually returned. A
 * restaurant list is drawn from the payload rather than parsed out of the prose, so
 * it cannot disagree with what the search found.
 */
function addReply({ text, cards = null, trace = [] }) {
  const pending = $('#thread').querySelector('.assistant-pending');
  if (pending) pending.remove();
  const wrap = el('div', 'msg assistant');
  wrap.append(el('div', 'who', 'G'));
  // The bubble and the cards stack in one column beside the avatar; as siblings of
  // the avatar they would have been laid out in a row.
  const say = el('div', 'say');
  const bubble = el('div', 'bubble md');
  bubble.innerHTML = renderMarkdown(text);
  say.append(bubble);
  const cardMarkup = cardsHtml(cards);
  if (cardMarkup) {
    say.insertAdjacentHTML('beforeend', cardMarkup);
    hydrateCards(say);
  }
  wrap.append(say);
  $('#thread').append(wrap);
  $('#thread').scrollTop = $('#thread').scrollHeight;
  return bubble;
}

/** Read the SSE body of POST /api/chat and render as it arrives. */
async function sendMessage(text) {
  addMessage('user', text);
  const input = $('#chat-input');
  input.value = '';
  $('#send').disabled = true;

  const history = conversation.slice(-HISTORY_TURNS);
  const res = await fetch('/api/chat', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, history }),
  });
  if (!res.ok) {
    addMessage('assistant', 'That did not go through. Try again.');
    $('#send').disabled = false;
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const trace = [];

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() ?? '';
    for (const chunk of chunks) {
      const line = chunk.trim();
      if (!line.startsWith('data:')) continue;
      let event;
      try { event = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (event.type === 'tool_call' || event.type === 'tool_result') {
        trace.push(event);
        renderPending(trace);
      } else if (event.type === 'final') {
        const reply = event.reply || '(no reply)';
        // The tool trace is for whoever is reading the console, not for the person
        // ordering: the chat shows the answer and the rows it came from.
        if (trace.length) console.debug('[twiggy] tool trace', trace);
        addReply({ text: reply, cards: event.cards ?? null, trace });
        conversation.push({ role: 'user', text }, { role: 'assistant', text: reply });
        if (conversation.length > HISTORY_TURNS * 4) conversation = conversation.slice(-HISTORY_TURNS * 2);
        // An order can be placed inside the chat turn, and the stream carries no
        // order event: ask for the order as soon as the turn ends.
        refreshOrder().catch(() => {});
      } else if (event.type === 'error') {
        const pending = $('#thread').querySelector('.assistant-pending');
        if (pending) pending.remove();
        addMessage('assistant', `Something broke: ${event.message}`);
      } else if (event.type === 'cart') {
        renderCart(event.cart);
      } else if (event.type === 'profile') {
        // The agent saved a diet the user stated, so the chips stop disagreeing
        // with what it just said.
        profile = event.profile;
        renderChips();
        renderSuggestions();
      }
    }
  }
  const leftover = $('#thread').querySelector('.assistant-pending');
  if (leftover) leftover.remove();
  $('#send').disabled = false;
  input.focus();
}

/* ------------------------------------------------------------------ cart -- */

function renderCart(cart) {
  lastCart = cart;
  applySpecialButton();
  syncRowActions();
  const body = $('#cart-body');
  const totals = $('#cart-totals');
  body.innerHTML = '';
  totals.innerHTML = '';
  $('#btn-place').disabled = !(cart?.items?.length);
  // The cart's own warnings (a closed kitchen, a line that no longer passes the
  // profile rules) belong in the panel, not in a toast that disappears before the
  // user has read it. This is what made a refused order look like a dead button.
  showNotice([...cartNotices(cart), staleCartNotice(cart?.updated_at)].filter(Boolean));

  if (!cart || !cart.items?.length) {
    body.className = 'muted';
    body.textContent = 'Nothing yet. Ask Genie for something.';
    return;
  }
  body.className = '';
  for (const item of cart.items) {
    const line = el('div', 'line');
    const left = el('div');
    left.append(el('span', 'qty', `${item.qty} × `), document.createTextNode(item.name));
    if (item.blocked) left.append(el('div', 'blocked', item.blocked_rules.map((r) => r.message).join('; ')));
    line.append(left);
    const right = el('div');
    right.append(el('span', null, rupees(item.line_total)));
    // +/- go through the same server path the chat uses (PATCH /api/cart/items/:id),
    // and the panel is redrawn from the server's answer: the totals, the delivery
    // fee, the tax and the budget warning are the server's, never the browser's.
    // The same stepper the dish rows in the chat draw: one control, not two.
    right.append(stepperNode(item.qty, { onStep: (delta) => setQty(item.dish_id, stepQty(item.qty, delta)) }));
    const rm = el('button', 'rm', '×');
    rm.title = 'Remove';
    rm.onclick = () => removeLine(item.dish_id);
    right.append(rm);
    line.append(right);
    body.append(line);
  }
  const t = cart.totals;
  totals.append(row('Subtotal', rupees(t.subtotal)));
  totals.append(row('Delivery', rupees(t.delivery_fee)));
  totals.append(row('Taxes', rupees(t.taxes)));
  const grand = el('div', 'grand');
  grand.append(el('span', null, 'Total'), el('span', null, rupees(t.total)));
  totals.append(grand);
  if (t.total > 2000) {
    const warn = el('p', 'fine');
    warn.textContent = 'Above ₹2,000: you will be asked to confirm the total again.';
    totals.append(warn);
  }
}

function row(label, value) {
  const line = el('div', 'row2');
  line.append(el('span', null, label), el('span', null, value));
  return line;
}

/** The refusal from the last attempt, kept until the next one. */
let placeFailure = '';

/** One line of context under the totals: why the button will refuse, or why it did. */
function showNotice(cartLines = []) {
  const node = $('#cart-notice');
  const text = noticeText({ cartLines, placeFailure });
  node.textContent = text;
  node.classList.toggle('hidden', !text);
}

async function refreshCart() {
  const data = await api('/api/cart');
  renderCart(data);
}

/** The dish Today's special is offering, and the cart it is being offered against. */
let specialDishId = null;
let lastCart = null;

/** The special's button says what tapping it will do, given what is already in the cart. */
function applySpecialButton() {
  const button = $('#btn-special');
  if (!specialDishId || !button) return;
  button.textContent = specialButtonState(lastCart, specialDishId).label;
}

/** Today's special: one dish, picked by the server from the date, filtered by the profile. */
async function refreshSpecial() {
  const card = $('#special-card');
  const body = $('#special-body');
  const button = $('#btn-special');
  const data = await api('/api/special').catch(() => null);
  if (!data?.ok || !data.special) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  specialDishId = data.special.dish_id;
  $('#special-day').textContent = data.day;
  body.className = '';
  body.innerHTML = '';
  body.append(el('div', 'special-name', data.special.name));
  body.append(el('div', 'special-meta', `${data.special.restaurant.name} - ${data.special.restaurant.cuisine} - Rs ${data.special.price}`));
  button.disabled = false;
  applySpecialButton();
  button.onclick = async () => {
    button.disabled = true;
    try {
      const cart = await api('/api/cart/items', { method: 'POST', body: { dish_id: data.special.dish_id, qty: 1 } });
      placeFailure = '';
      renderCart(cart);
      const qty = specialButtonState(cart, data.special.dish_id).qty;
      toast(`${data.special.name} in the cart: ${qty}.`);
    } catch (err) {
      placeFailure = placeFailureMessage(err);
      toast(err.message);
      await refreshCart().catch(() => {});
    } finally {
      button.disabled = false;
    }
  };
}

/* ------------------------------------------------ the rows you can act on -- */

/**
 * Add one dish from its row in the chat.
 *
 * The button is a second way into the same place the chat goes: POST /api/cart/items,
 * where the diet, the allergens and the budget are checked before anything enters the
 * cart. A button is not a bypass, so a refusal lands exactly where the chat's does -
 * the panel's notice and a toast - with the rule that refused it.
 */
async function addDish(dishId, name) {
  if (!dishId) return;
  try {
    const cart = await api('/api/cart/items', { method: 'POST', body: { dish_id: dishId, qty: 1 } });
    placeFailure = '';
    renderCart(cart);
    const qty = (cart.items ?? []).find((item) => item.dish_id === dishId)?.qty ?? 0;
    toast(`${name || 'That dish'} in the cart: ${qty}.`);
  } catch (err) {
    placeFailure = placeFailureMessage(err);
    toast(err.message);
    await refreshCart().catch(() => {});
  }
}

/**
 * Redraw the control on every dish row from the cart the server last returned:
 * Add while the dish is out of the cart, the stepper once it is in. Nothing here
 * counts anything itself - the quantity is the server's.
 */
function syncRowActions() {
  for (const card of document.querySelectorAll('.dcard[data-dish-id]')) {
    const dishId = card.dataset.dishId;
    const slot = card.querySelector('.dact');
    if (!dishId || !slot) continue;
    const qty = (lastCart?.items ?? []).find((item) => item.dish_id === dishId)?.qty ?? 0;
    const state = dishActionState({ blocked: card.dataset.blocked === '1', qty });
    slot.textContent = '';
    if (state.kind === 'add') {
      slot.append(addNode('Add', { onAdd: () => addDish(dishId, card.dataset.dishName) }));
    } else if (state.kind === 'stepper') {
      slot.append(stepperNode(state.qty, { onStep: (delta) => setQty(dishId, stepQty(state.qty, delta)) }));
    }
  }
}

/** A restaurant row opens its menu by asking for it, exactly as typing the name would. */
function hydrateCards(root) {
  for (const card of root.querySelectorAll('.rcard[data-restaurant]')) {
    if (card.dataset.bound === '1') continue;
    card.dataset.bound = '1';
    const open = () => askForMenu(card.dataset.restaurant);
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
  }
  syncRowActions();
}

/** What typing the restaurant's name would have done, without the typing. */
function askForMenu(name) {
  if (!name || $('#send').disabled) return;
  sendMessage(name);
}

/** Change one line's quantity on the server, then draw whatever the server says. */
async function setQty(dishId, qty) {
  try {
    const cart = await api(`/api/cart/items/${dishId}`, { method: 'PATCH', body: { qty } });
    placeFailure = '';
    renderCart(cart);
  } catch (err) {
    placeFailure = placeFailureMessage(err);
    toast(err.message);
    await refreshCart().catch(() => {});
  }
}

/** Drop one line on the server, then draw whatever the server says. */
async function removeLine(dishId) {
  try {
    const cart = await api(`/api/cart/items/${dishId}`, { method: 'DELETE' });
    placeFailure = '';
    renderCart(cart);
  } catch (err) {
    placeFailure = placeFailureMessage(err);
    toast(err.message);
    await refreshCart().catch(() => {});
  }
}

/** The human path through the same capability: preview, then place with the id. */
async function placeOrder() {
  const button = $('#btn-place');
  placeFailure = '';
  button.disabled = true;
  button.textContent = 'Getting a confirmation…';
  try {
    const preview = await api('/api/orders/preview', { method: 'POST', body: {} });
    if (!preview.ok) throw Object.assign(new Error(preview.error.message), { code: preview.error.code });
    if (preview.requires_explicit_ack) {
      const ok = confirm(`${preview.items.map((i) => `${i.qty} × ${i.name}`).join('\n')}\n\nTotal ${rupees(preview.totals.total)} — that is over ₹2,000. Place it?`);
      if (!ok) {
        toast('Nothing placed and nothing charged. Confirm again if you still want it.');
        return;
      }
    }
    button.textContent = 'Placing…';
    const placed = await api('/api/orders', {
      method: 'POST',
      body: { confirmation_id: preview.confirmation_id, acknowledge_high_value: Boolean(preview.requires_explicit_ack) },
    });
    if (!placed.ok) throw Object.assign(new Error(placed.error.message), { code: placed.error.code });
    toast(`Ordered ${placed.order.code} — arriving in about ${placed.order.eta_minutes} minutes.`);
    placeFailure = '';
    await refreshCart();
    await refreshOrder();
  } catch (err) {
    placeFailure = placeFailureMessage(err);
    showNotice(cartNotices(await api('/api/cart').catch(() => null)));
    toast(err.message);
  } finally {
    button.textContent = 'Preview & place order';
    button.disabled = false;
    refreshCart();
  }
}

/* ----------------------------------------------------------------- order -- */

async function refreshOrder() {
  const data = await api('/api/orders');
  const order = data.orders?.[0];
  const state = orderCardState(order);
  const card = $('#order-card');
  if (!state.visible) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  $('#order-code').textContent = state.code;
  const list = $('#order-timeline');
  list.innerHTML = '';
  for (const stage of state.stages) {
    const li = el('li');
    if (stage.done) li.classList.add('done');
    if (stage.now) li.classList.add('now');
    li.append(el('span', 'bead'));
    li.append(el('span', null, stage.label));
    list.append(li);
  }
  $('#order-eta').textContent = state.etaLabel;
  $('#btn-cancel').classList.toggle('hidden', !state.canCancel);
}

function startPolling() {
  if (polling) clearInterval(polling);
  // Poll whether or not the card is on screen yet. It used to skip while the card
  // was hidden, and an order placed through the chat - the main way people order -
  // left the card hidden, so nothing ever fetched it and the page only showed the
  // order after a reload. A failed refresh is surfaced instead of swallowed.
  polling = setInterval(() => {
    refreshOrder().catch(() => showNotice('Could not refresh the order just now. It is still running.'));
  }, 15000);
}

/* --------------------------------------------------------------- browse --- */

async function browse() {
  const card = $('#browse-card');
  card.classList.toggle('hidden');
  if (card.classList.contains('hidden')) return;
  const list = $('#browse-list');
  list.innerHTML = '<span class="muted small">loading…</span>';
  const data = await api('/api/restaurants');
  list.innerHTML = '';
  for (const r of data.restaurants ?? []) {
    const item = el('div', 'rest');
    item.append(el('b', null, r.name));
    const meta = el('div', 'meta');
    meta.append(el('span', null, r.cuisine));
    meta.append(el('span', null, `★ ${r.rating}`));
    meta.append(el('span', null, `${r.eta_minutes} min`));
    meta.append(el('span', null, `from ${rupees(r.cheapest_matching_dish)}`));
    item.append(meta);
    item.onclick = () => {
      $('#chat-input').value = `Order from ${r.name}, whatever they recommend`;
      $('#chat-form').requestSubmit();
    };
    list.append(item);
  }
  if (!(data.restaurants ?? []).length) list.textContent = 'Nothing fits your filters in this city.';
}

/* --------------------------------------------------------------- account -- */

/**
 * The account panel: who this is, and what they have ordered.
 *
 * The orders are the session's own - the API scopes the query to the signed-in user,
 * so a demo account shows its own history and nobody sees anyone else's. Read only: a
 * past order is a record, and ordering again is the chat's job, through the same
 * guarded cart path.
 */
async function showAccount() {
  const card = $('#profile-card');
  card.classList.toggle('hidden');
  if (card.classList.contains('hidden')) return;
  const allergens = profile.allergens?.length ? ` · no ${profile.allergens.join(', ')}` : '';
  $('#profile-summary').textContent = `${profile.diet}${allergens} · ${profile.city}`;
  const list = $('#history-list');
  list.innerHTML = '<span class="muted small">loading…</span>';
  try {
    const data = await api('/api/orders');
    list.innerHTML = historyHtml(data.orders ?? []);
  } catch {
    list.textContent = 'Could not load your orders just now. Try again in a moment.';
  }
}

/* ------------------------------------------------------------------ boot -- */

function bind() {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      $('#login-form').classList.toggle('hidden', tab.dataset.tab !== 'login');
      $('#signup-form').classList.toggle('hidden', tab.dataset.tab !== 'signup');
    };
  });

  $('#login-form').onsubmit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      await api('/api/auth/login', { method: 'POST', body: { email: form.get('email'), password: form.get('password') } });
      await showApp();
    } catch (err) {
      toast(err.message);
    }
  };

  $('#signup-form').onsubmit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      await api('/api/auth/signup', {
        method: 'POST',
        body: {
          name: form.get('name'),
          email: form.get('email'),
          password: form.get('password'),
          city: form.get('city'),
          diet: form.get('diet'),
          address_line: form.get('address_line') || `Home, ${form.get('city')}`,
        },
      });
      await showApp();
    } catch (err) {
      toast(err.message);
    }
  };

  document.querySelectorAll('[data-demo]').forEach((button) => {
    button.onclick = async () => {
      try {
        await api('/api/auth/login', { method: 'POST', body: { email: button.dataset.demo, password: 'twiggy123' } });
        await showApp();
      } catch (err) {
        toast(err.message);
      }
    };
  });

  $('#chat-form').onsubmit = (event) => {
    event.preventDefault();
    const text = $('#chat-input').value.trim();
    if (text) sendMessage(text);
  };

  $('#btn-place').onclick = placeOrder;
  $('#btn-clear').onclick = async () => {
    await api('/api/cart', { method: 'DELETE' });
    refreshCart();
  };
  $('#btn-restaurants').onclick = browse;
  $('#btn-profile').onclick = showAccount;
  $('#btn-edit-profile').onclick = async () => {
    const diet = prompt('Diet: veg, jain, eggetarian or nonveg', profile.diet);
    if (!diet) return;
    const allergens = prompt('Allergens, comma separated (peanut, dairy, gluten, soy, egg, shellfish, tree_nut)', profile.allergens.join(', '));
    try {
      await api('/api/me', { method: 'PATCH', body: { diet, allergens: (allergens ?? '').split(',').map((a) => a.trim()).filter(Boolean) } });
      await refreshProfile();
      toast('Profile updated. The new rules apply to the very next search.');
    } catch (err) {
      toast(err.message);
    }
  };
  $('#btn-logout').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    conversation = [];
    location.reload();
  };
  $('#btn-cancel').onclick = async () => {
    const data = await api('/api/orders');
    const order = data.orders?.[0];
    if (!order) return;
    try {
      await api(`/api/orders/${order.id}/cancel`, { method: 'POST', body: { reason: 'cancelled in the UI' } });
      await refreshOrder();
      toast('Order cancelled.');
    } catch (err) {
      toast(err.message);
    }
  };
}

async function boot() {
  bind();
  // Show the sign-in screen straight away: a cold start plus a hosted database can
  // take a few seconds, and a blank "Loading" page for that long reads as broken.
  // If a session turns out to exist, we swap to the app a moment later.
  showAuth();
  try {
    await api('/api/me');
    await showApp();
  } catch {
    /* no session: the sign-in screen is already up */
  }
}

boot();
