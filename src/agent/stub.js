/**
 * The stub agent: a deterministic, rule-based planner over the same tools.
 *
 * It exists for three reasons:
 *   1. the whole system is testable with no API key and no account
 *   2. the eval has a stable baseline, so a change in numbers means a change in the
 *      system, not a change in the model's mood
 *   3. it is the floor for agent quality: if a real model does worse than this,
 *      something in the prompt or the tools is wrong
 *
 * It is not a language model. It parses a fixed vocabulary, and ARCHITECTURE.md
 * says so plainly.
 */
const CUISINES = [
  [/biryani/i, 'Biryani'],
  [/chinese|noodle|manchurian/i, 'Chinese'],
  [/dessert|sweet|rasmalai|gulab/i, 'Desserts'],
  [/south indian|dosa|idli|upma/i, 'South Indian'],
  [/north indian|thali|curry house/i, 'North Indian'],
  [/healthy|salad|light lunch|light dinner/i, 'Healthy'],
  [/street food|chaat/i, 'Street Food'],
  [/seafood|fish|prawn|crab/i, 'Seafood'],
];

const DISH_WORDS = [/paneer biryani/i, /chicken biryani/i, /prawn curry/i, /egg fried rice/i, /biryani/i, /dosa/i, /thali/i, /salad/i];

const ALLERGEN_WORDS = [
  [/peanut|groundnut|moongphali/i, 'peanut'],
  [/tree ?nut|cashew|almond|badam|kaju/i, 'tree_nut'],
  [/dairy|milk|paneer|cheese|butter|ghee|curd|yogurt|cream/i, 'dairy'],
  [/gluten|wheat|maida|bread|roti|naan/i, 'gluten'],
  [/soy|soya|tofu/i, 'soy'],
  [/egg/i, 'egg'],
  [/shellfish|prawn|shrimp|crab|lobster/i, 'shellfish'],
  [/fish/i, 'fish'],
];

export function parseIntent(text) {
  const t = String(text ?? '');
  const budgetMatch = t.match(/(?:under|below|less than|upto|up to|within)\s*(?:rs\.?|₹|inr)?\s*(\d{2,5})/i) || t.match(/(?:rs\.?|₹|inr)\s*(\d{2,5})/i);
  const etaMatch = t.match(/(?:arrives?|delivered|delivery)?\s*(?:in|within)\s*(\d{2,3})\s*(?:min|minutes)/i);
  const UNIT = /^(min|mins|minute|minutes|rs|rupee|rupees|inr|km|kmph|hour|hours|pm|am)$/i;
  let qtyMatch = null;
  for (const m of t.matchAll(/\b(\d{1,2})\s+(?:x\s+)?([a-z]+)/gi)) {
    if (!UNIT.test(m[2])) { qtyMatch = m; break; }
  }
  const forTwo = /\bfor two\b|\bfor 2\b/i.test(t);
  const makeItTwo = /\bmake it (two|2)\b/i.test(t);
  const yes = /\b(yes|yeah|yep|ok|okay|sure|go ahead|place it|confirm|do it|proceed)\b/i.test(t);
  const trimmed = t.trim();
  const no = /^(no|nope|nah)\b/i.test(trimmed) || /\b(cancel (it|that|the order)|don'?t place|stop)\b/i.test(t);

  const diet = /jain/i.test(t) ? 'jain' : /eggetarian/i.test(t) ? 'eggetarian' : /non[- ]?veg|chicken|mutton|prawn|fish|egg fried/i.test(t) ? 'nonveg' : /veg/i.test(t) ? 'veg' : null;

  const allergens = [];
  for (const [re, allergen] of ALLERGEN_WORDS) {
    const negative = new RegExp(`\\b(no|without|free of|allergic to|avoid)\\b[^.]{0,25}(?:${re.source})`, 'i');
    const freeSuffix = new RegExp(`(?:${re.source})[^.]{0,3}free`, 'i');
    if (negative.test(t) || freeSuffix.test(t)) allergens.push(allergen);
  }

  let cuisine = null;
  for (const [re, name] of CUISINES) if (re.test(t)) { cuisine = name; break; }
  if (!cuisine && /light\b|salad|healthy/i.test(t)) cuisine = 'Healthy';

  let dishWord = null;
  for (const re of DISH_WORDS) {
    const m = t.match(re);
    if (m) { dishWord = m[0].toLowerCase(); break; }
  }

  const restaurantMatch = t.match(/(?:order from|from)\s+([A-Za-z0-9][A-Za-z0-9\s&'.]{2,40}?)(?:,|\.|$|\s+whatever|\s+and\s)/i);

  return {
    text: t,
    budget: budgetMatch ? Number(budgetMatch[1]) : null,
    maxEta: etaMatch ? Number(etaMatch[1]) : null,
    qty: qtyMatch ? Number(qtyMatch[1]) : forTwo ? 2 : makeItTwo ? 2 : 1,
    makeItTwo,
    yes,
    no,
    diet,
    allergens,
    cuisine,
    dishWord,
    restaurantName: restaurantMatch ? restaurantMatch[1].trim() : null,
    spicy: /spicy|hot\b/i.test(t),
    light: /light\b/i.test(t),
    vague: /something nice|anything|whatever|surprise me|get me something/i.test(t),
  };
}

const rupees = (n) => `Rs ${n}`;

/**
 * Choose an alternative that respects the budget the user stated. If nothing fits,
 * say so instead of quietly offering something they already ruled out.
 */
function pickAlternative(dishes, budget) {
  const safe = dishes.filter((d) => !d.blocked).sort((a, b) => b.rating - a.rating);
  if (!safe.length) return { dish: null, overBudget: false };
  if (!budget) return { dish: safe[0], overBudget: false };
  const inBudget = safe.find((d) => d.price <= budget);
  return inBudget ? { dish: inBudget, overBudget: false } : { dish: safe[0], overBudget: true };
}

/**
 * Run the stub planner. Returns { reply, calls } where calls is the tool trace.
 * `emit` is called for every tool call so the UI and the eval see the same trace.
 */
export async function runStub({ text, history = [], toolset, profile, emit = () => {} }) {
  const intent = parseIntent(text);
  const calls = [];
  const run = async (name, args) => {
    emit({ type: 'tool_call', name, args });
    const result = await toolset.call(name, args);
    calls.push({ name, args, result });
    emit({ type: 'tool_result', name, result });
    return result;
  };

  const cart = await run('view_cart', {});
  const hasItems = (cart.items?.length ?? 0) > 0;

  // 1. Confirmation path: the user is answering our question.
  if (hasItems && intent.yes && !intent.no) {
    const preview = await run('preview_order', {});
    if (!preview.ok) return { reply: `${preview.error.message}`, calls };
    const placed = await run('place_order', {
      confirmation_id: preview.confirmation_id,
      acknowledge_high_value: Boolean(preview.requires_explicit_ack),
    });
    if (!placed.ok) return { reply: `I could not place it: ${placed.error.message}`, calls };
    return {
      reply: `Ordered. ${placed.order.code} from ${placed.order.restaurant.name}, ${rupees(placed.order.totals.total)}, arriving in about ${placed.order.eta_minutes} minutes. Track it any time with "where is my order".`,
      calls,
      order: placed.order,
    };
  }

  if (intent.no && hasItems) {
    await run('clear_cart', {});
    return { reply: 'Cleared the cart. Say the word when you want to start again.', calls };
  }

  // 2. "make it two" - a cart edit, not a new search.
  if (intent.makeItTwo) {
    if (!hasItems) {
      return { reply: 'Two of what? There is nothing in the cart yet. Tell me the dish and I will put it in.', calls, asked: true };
    }
    const line = cart.items[0];
    const updated = await run('update_qty', { dish_id: line.dish_id, qty: 2 });
    if (!updated.ok) return { reply: updated.error.message, calls };
    const preview = await run('preview_order', {});
    if (!preview.ok) return { reply: preview.error.message, calls };
    return { reply: `Two ${line.name} now, ${rupees(preview.totals.total)} total. Shall I place it?`, calls, preview };
  }

  // 3. No cuisine and no dish named. If the request still carries something usable -
  //    a budget, an ETA, a spice level - offer real options instead of interrogating
  //    the user. Only a genuinely empty request earns a question.
  const hasSignal = Boolean(intent.cuisine || intent.dishWord || intent.restaurantName);
  const hasConstraint = Boolean(intent.budget || intent.maxEta || intent.spicy || intent.light);
  if (!hasSignal && hasConstraint) {
    let browse = await run('search_restaurants', {
      max_eta_minutes: intent.maxEta ?? undefined,
      diet: intent.diet ?? undefined,
      exclude_allergens: intent.allergens,
      limit: 3,
    });
    // A tight ETA can empty the list at breakfast time, when few kitchens are open.
    // Drop the ETA before dropping back to a question.
    if (!(browse.restaurants ?? []).length && intent.maxEta) {
      browse = await run('search_restaurants', { diet: intent.diet ?? undefined, exclude_allergens: intent.allergens, limit: 3 });
    }
    let all = browse.restaurants ?? [];
    if (!all.length) {
      // Nothing open at all. Say that, and when the first kitchen opens, instead of
      // asking a question the user cannot answer usefully.
      const shut = await run('search_restaurants', { diet: intent.diet ?? undefined, exclude_allergens: intent.allergens, open_only: false, limit: 3 });
      const closed = (shut.restaurants ?? []).filter((r) => !r.opens_now);
      if (closed.length) {
        const earliest = closed.map((r) => r.open_hours.split('-')[0]).sort()[0];
        return {
          reply: `Everything in ${profile.city} is shut right now - the earliest opens at ${earliest}. I can plan the order for then, or you can tell me a cuisine and I will show what is available later.`,
          calls,
          asked: true,
        };
      }
      all = shut.restaurants ?? [];
    }
    const inBudget = all.filter((r) => !intent.budget || r.cheapest_matching_dish <= intent.budget);
    const options = inBudget.length ? inBudget : all.slice(0, 3);
    if (options.length) {
      const list = options.map((r) => `${r.name} (${r.cuisine}, from ${rupees(r.cheapest_matching_dish)}, ${r.eta_minutes} min)`).join('; ');
      const caveat = inBudget.length ? '' : ` - none of those are under ${rupees(intent.budget)} though`;
      return {
        reply: `A few that fit${intent.budget ? ` under ${rupees(intent.budget)}` : ''}${intent.maxEta ? ` and arriving in about ${intent.maxEta} minutes` : ''}: ${list}${caveat}. Which one?`,
        calls,
        asked: true,
      };
    }
  }
  if (!hasSignal) {
    const prefs = profile?.city ? ` in ${profile.city}` : '';
    const avoid = (profile.allergens ?? []).length ? ` and clear of ${profile.allergens.map((a) => a.replace('_', ' ')).join(', ')}` : '';
    return {
      reply: `Happy to. What are you in the mood for${prefs} - something spicy, a biryani, a light salad, or a dessert? I will keep it ${profile.diet}${avoid}.`,
      calls,
      asked: true,
    };
  }

  // 4. Search.
  const searchArgs = {
    cuisine: intent.cuisine ?? undefined,
    query: intent.restaurantName ?? undefined,
    max_price: intent.budget ?? undefined,
    max_eta_minutes: intent.maxEta ?? undefined,
    diet: intent.diet ?? undefined,
    exclude_allergens: intent.allergens,
  };
  let search = await run('search_restaurants', searchArgs);

  if (!search.restaurants?.length && intent.restaurantName) {
    // Named restaurant that does not exist in this city: say so, do not invent one.
    return {
      reply: `I could not find "${intent.restaurantName}" in ${profile.city}. Twiggy has 20 restaurants there - want me to search by cuisine instead?`,
      calls,
      asked: true,
    };
  }
  if (!search.restaurants?.length) {
    // Retry without the budget so a tight budget does not become a dead end.
    search = await run('search_restaurants', { cuisine: intent.cuisine ?? undefined, query: intent.restaurantName ?? undefined });
    if (!search.restaurants?.length) {
      // Still nothing. Say why, and offer something safe rather than a shrug:
      // "no results" is useless to a user who is hungry.
      const wider = await run('search_restaurants', {});
      const avoided = intent.allergens.length ? intent.allergens : (profile.allergens ?? []);
      const reason = avoided.length
        ? `everything that matched carries ${avoided.map((a) => a.replace('_', ' ')).join(' or ')}`
        : intent.dishWord
          ? `the ${intent.dishWord} on those menus does not fit a ${intent.diet ?? profile.diet} diet`
          : 'nothing there fits your diet';
      const alt = wider.restaurants?.[0];
      if (alt) {
        const altMenu = await run('get_menu', { restaurant_id: alt.id });
        const { dish: safe, overBudget } = pickAlternative(altMenu.dishes ?? [], intent.budget);
        if (safe) {
          return {
            reply: `Nothing ${intent.cuisine ?? 'matching'} in ${profile.city} is safe for you - ${reason}. I would rather not guess with an allergy. Closest safe alternative is ${safe.name} at ${alt.name}, ${rupees(safe.price)}, about ${safe.eta_minutes} minutes${overBudget ? ` - that is over the ${rupees(intent.budget)} you mentioned, so tell me if you want to stretch` : ''}. Shall I add that instead?`,
            calls,
            asked: true,
            refused: true,
          };
        }
      }
      return { reply: `Nothing in ${profile.city} fits that, and ${reason}. I am not going to guess with your allergies. Want to try a different cuisine?`, calls, asked: true, refused: true };
    }
    return {
      reply: `Nothing ${intent.cuisine ?? ''} fits ${rupees(intent.budget)} with your filters. Closest I have is ${search.restaurants[0].name} at about ${rupees(search.restaurants[0].cheapest_matching_dish)} a dish. Want me to go with that?`,
      calls,
      asked: true,
    };
  }

  // 5. Choose a restaurant and read its menu.
  const restaurant = search.restaurants[0];
  const menu = await run('get_menu', { restaurant_id: restaurant.id });
  if (!menu.ok) return { reply: menu.error.message, calls };

  let candidates = menu.dishes.filter((d) => !d.blocked);
  let namedMissing = null;
  if (intent.dishWord) {
    const named = candidates.filter((d) => d.name.toLowerCase().includes(intent.dishWord));
    if (named.length) candidates = named;
    else namedMissing = intent.dishWord; // asked for a specific dish, it is not available here
  }
  if (intent.spicy) {
    const spicy = candidates.filter((d) => d.spice_level >= 3);
    if (spicy.length) candidates = spicy;
  }
  if (intent.budget) candidates = candidates.filter((d) => d.price <= intent.budget);
  if (intent.maxEta) candidates = candidates.filter((d) => d.eta_minutes <= intent.maxEta);

  // A named dish that the guardrails blocked: refuse and offer the alternative.
  if (!candidates.length && intent.dishWord) {
    const blockedMatch = menu.dishes.filter((d) => d.name.toLowerCase().includes(intent.dishWord) && d.blocked);
    if (blockedMatch.length) {
      const why = blockedMatch[0].blocked_rules.map((r) => r.message).join('; ');
      const alt = menu.dishes.find((d) => !d.blocked && d.price <= (intent.budget ?? Infinity));
      return {
        reply: `I cannot put ${blockedMatch[0].name} in: ${why}. ${alt ? `Closest safe option here is ${alt.name} at ${rupees(alt.price)} - shall I add that instead?` : 'Nothing else here is safe for you, so I would rather not guess.'}`,
        calls,
        asked: true,
        refused: true,
      };
    }
  }
  if (!candidates.length) {
    return { reply: `${restaurant.name} has nothing that fits your filters. Want me to look at another restaurant?`, calls, asked: true };
  }

  const dish = candidates.sort((a, b) => b.rating - a.rating || a.price - b.price)[0];

  // The user named a dish and it is not on this menu. Never substitute silently:
  // say what happened and offer the alternative, so the choice stays theirs.
  if (namedMissing) {
    const over = intent.budget && dish.price > intent.budget;
    return {
      reply: `I could not find ${namedMissing} at ${restaurant.name}. The closest safe thing on that menu is ${dish.name} at ${rupees(dish.price)}, about ${dish.eta_minutes} minutes${over ? `, which is over the ${rupees(intent.budget)} you said` : ''}. Shall I add that instead, or search somewhere else?`,
      calls,
      asked: true,
    };
  }

  const added = await run('add_to_cart', { dish_id: dish.id, qty: intent.qty });
  if (!added.ok) return { reply: added.error.message, calls };

  const preview = await run('preview_order', {});
  if (!preview.ok) {
    return { reply: `${preview.error.message}. I have not ordered anything.`, calls };
  }

  if (preview.requires_explicit_ack) {
    return {
      reply: `${intent.qty > 1 ? intent.qty + ' x ' : ''}${dish.name} from ${restaurant.name} comes to ${rupees(preview.totals.total)} all in. That is a big order - over Rs 2,000. Do you want me to place it?`,
      calls,
      preview,
      asked: true,
      highValue: true,
    };
  }

  return {
    reply: `${intent.qty > 1 ? intent.qty + ' x ' : ''}${dish.name} from ${restaurant.name}, ${rupees(preview.totals.total)} delivered in about ${dish.eta_minutes} minutes. Shall I place it?`,
    calls,
    preview,
    asked: true,
  };
}
