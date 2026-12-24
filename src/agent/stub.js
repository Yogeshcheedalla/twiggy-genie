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
import { priceCart } from '../domain/policy.js';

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

/**
 * The diet a message states outright, or null.
 *
 * Deliberately narrow: only words that name a diet. "chicken biryani" implies
 * non-veg for this one order, but it is not the user telling us to change their
 * profile, so it does not come through here.
 */
export function statedDiet(text) {
  const t = String(text ?? '');
  if (/\bjain\b/i.test(t)) return 'jain';
  if (/\begg(etarian|.?tarian)\b|\begg only\b/i.test(t)) return 'eggetarian';
  if (/\bnon[\s-]?veg(etarian)?\b|\bnonveg\b|\bnon[\s-]?vegetarian\b/i.test(t)) return 'nonveg';
  if (/\b(veg|vegetarian|pure veg)\b/i.test(t) && !/\bnon[\s-]?veg/i.test(t)) return 'veg';
  return null;
}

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

  // An explicit diet statement, then a dish that implies one for this order only.
  const dietStated = statedDiet(t);
  const diet = dietStated ?? (/non[- ]?veg|chicken|mutton|prawn|fish|egg fried/i.test(t) ? 'nonveg' : null);
  const qtyStated = Boolean(qtyMatch || forTwo || makeItTwo);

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

  const vague = /something nice|anything|whatever|surprise me|get me something/i.test(t);

  // A bare answer to "which one?" - a name on its own, with nothing else in it.
  // Only a message that carries no other signal is read this way, so "veg" or
  // "under 300" is never mistaken for a restaurant.
  let restaurantName = restaurantMatch ? restaurantMatch[1].trim() : null;
  const restaurantFromPhrase = Boolean(restaurantName);
  if (!restaurantName) {
    const bare = trimmed.replace(/^(order|get|i want|i'll have|give me)\s+/i, '').replace(/[.?!]+$/, '');
    const otherSignal = Boolean(
      dietStated || cuisine || dishWord || budgetMatch || etaMatch || qtyStated || yes || no || makeItTwo || vague
      || /\b(spicy|light|something|anything|whatever)\b/i.test(bare),
    );
    if (!otherSignal && /^[A-Za-z][A-Za-z0-9 .&'-]{2,40}$/.test(bare) && bare.split(/\s+/).length <= 5) restaurantName = bare;
  }

  return {
    text: t,
    budget: budgetMatch ? Number(budgetMatch[1]) : null,
    maxEta: etaMatch ? Number(etaMatch[1]) : null,
    qty: qtyMatch ? Number(qtyMatch[1]) : forTwo ? 2 : makeItTwo ? 2 : 1,
    makeItTwo,
    yes,
    no,
    diet,
    dietStated,
    qtyStated,
    allergens,
    cuisine,
    dishWord,
    restaurantName,
    restaurantFromPhrase,
    spicy: /spicy|hot\b/i.test(t),
    light: /light\b/i.test(t),
    vague,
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
/** What earlier turns already settled, so a follow-up does not start from zero. */
export function contextFromHistory(history = []) {
  const ctx = {
    diet: null, budget: null, maxEta: null, qty: null, cuisine: null, dishWord: null,
    restaurantName: null, spicy: false, light: false, allergens: [], askedOpening: false,
  };
  for (const turn of history ?? []) {
    if (turn?.role === 'assistant') {
      if (/what are you in the mood for/i.test(String(turn.text ?? ''))) ctx.askedOpening = true;
      continue;
    }
    const earlier = parseIntent(turn?.text ?? '');
    if (earlier.dietStated) ctx.diet = earlier.diet;
    if (earlier.budget) ctx.budget = earlier.budget;
    if (earlier.maxEta) ctx.maxEta = earlier.maxEta;
    if (earlier.qtyStated) ctx.qty = earlier.qty;
    if (earlier.cuisine) ctx.cuisine = earlier.cuisine;
    if (earlier.dishWord) ctx.dishWord = earlier.dishWord;
    if (earlier.restaurantName && earlier.restaurantFromPhrase) ctx.restaurantName = earlier.restaurantName;
    if (earlier.spicy) ctx.spicy = true;
    if (earlier.light) ctx.light = true;
    for (const allergen of earlier.allergens) if (!ctx.allergens.includes(allergen)) ctx.allergens.push(allergen);
  }
  return ctx;
}

/**
 * This turn's intent on top of what earlier turns settled.
 *
 * The current message wins where it says something; otherwise the last thing the
 * user said about that dimension still holds. Turn-local things - yes, no, "make
 * it two" - are never carried over: an old "yes" must not place a new order.
 */
export function mergeIntent(intent, prior, profile) {
  return {
    diet: intent.dietStated ? intent.diet : (prior.diet ?? profile?.diet ?? 'veg'),
    budget: intent.budget ?? prior.budget ?? null,
    maxEta: intent.maxEta ?? prior.maxEta ?? null,
    qty: intent.qtyStated ? intent.qty : (prior.qty ?? 1),
    cuisine: intent.cuisine ?? prior.cuisine ?? null,
    dishWord: intent.dishWord ?? prior.dishWord ?? null,
    restaurantName: intent.restaurantName ?? prior.restaurantName ?? null,
    restaurantFromPhrase: intent.restaurantName ? intent.restaurantFromPhrase : Boolean(prior.restaurantName),
    spicy: intent.spicy || prior.spicy,
    light: intent.light || prior.light,
    allergens: [...new Set([...intent.allergens, ...prior.allergens])],
  };
}

/**
 * Run the stub planner. Returns { reply, calls } where calls is the tool trace.
 * `emit` is called for every tool call so the UI and the eval see the same trace.
 */
export async function runStub({ text, history = [], toolset, profile, emit = () => {} }) {
  const intent = parseIntent(text);
  const prior = contextFromHistory(history);
  const ctx = mergeIntent(intent, prior, profile);
  const calls = [];
  const run = async (name, args) => {
    emit({ type: 'tool_call', name, args });
    const result = await toolset.call(name, args);
    calls.push({ name, args, result });
    emit({ type: 'tool_result', name, result });
    return result;
  };

  const diet = ctx.diet;
  const dietWord = diet === 'nonveg' ? 'non-veg' : diet;
  const allergens = ctx.allergens;
  const avoidText = (allergens.length ? allergens : (profile?.allergens ?? [])).map((a) => a.replace('_', ' ')).join(', ');
  // A budget is what the user is willing to pay, delivery and tax included, not a
  // ceiling on the dish price. Filtering on the dish alone let a Rs 130 dish turn
  // into a Rs 159 order against "under 150".
  const totalFor = (price, qty = 1) => priceCart([{ unit_price: price, qty }]).total;
  const fitsBudget = (price, qty = 1) => !ctx.budget || totalFor(price, qty) <= ctx.budget;

  const cart = await run('view_cart', {});
  const hasItems = (cart.items?.length ?? 0) > 0;

  // 1. Confirmation path: the user is answering our question.
  if (hasItems && intent.yes && !intent.no) {
    const preview = await run('preview_order', { stated_budget: ctx.budget ?? undefined });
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
    const preview = await run('preview_order', { stated_budget: ctx.budget ?? undefined });
    if (!preview.ok) return { reply: preview.error.message, calls };
    return { reply: `Two ${line.name} now, ${rupees(preview.totals.total)} total. Shall I place it?`, calls, preview };
  }

  /**
   * Offer three real restaurants instead of asking another question. Used when the
   * request carries a usable constraint, and again when a user answers our opening
   * question with something the parser cannot place - asking the same question
   * twice is how a conversation gets stuck.
   */
  const offerOptions = async (heading) => {
    let browse = await run('search_restaurants', {
      max_eta_minutes: ctx.maxEta ?? undefined,
      diet,
      exclude_allergens: allergens,
      limit: 3,
    });
    // A tight ETA can empty the list at breakfast time, when few kitchens are open.
    // Drop the ETA before dropping back to a question.
    if (!(browse.restaurants ?? []).length && ctx.maxEta) {
      browse = await run('search_restaurants', { diet, exclude_allergens: allergens, limit: 3 });
    }
    let all = browse.restaurants ?? [];
    if (!all.length) {
      // Nothing open at all. Say that, and when the first kitchen opens, instead of
      // asking a question the user cannot answer usefully.
      const shut = await run('search_restaurants', { diet, exclude_allergens: allergens, open_only: false, limit: 3 });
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
    const inBudget = all.filter((r) => fitsBudget(r.cheapest_matching_dish));
    const options = inBudget.length ? inBudget : all.slice(0, 3);
    if (!options.length) return null;
    const list = options.map((r) => `${r.name} (${r.cuisine}, from ${rupees(r.cheapest_matching_dish)}, ${r.eta_minutes} min)`).join('; ');
    const caveat = inBudget.length ? '' : ` - none of those come in under ${rupees(ctx.budget)} all in though`;
    return {
      reply: `${heading}: ${list}${caveat}. Which one?`,
      calls,
      asked: true,
    };
  };

  // A "yes" with nothing in the cart has nothing to confirm. Say that instead of
  // repeating the last search or asking a question it cannot answer.
  if (intent.yes && !hasItems && !ctx.cuisine && !ctx.dishWord && !ctx.restaurantName) {
    return { reply: 'There is nothing in the cart yet, so there is nothing to confirm. Tell me a dish or a cuisine and I will put it together.', calls, asked: true };
  }

  // 3. No cuisine, no dish and no restaurant named. If the request still carries
  //    something usable - a diet, a budget, an ETA, a spice level - offer real
  //    options instead of interrogating the user.
  const hasSignal = Boolean(ctx.cuisine || ctx.dishWord || ctx.restaurantName);
  const hasConstraint = Boolean(ctx.budget || ctx.maxEta || ctx.spicy || ctx.light || intent.dietStated);

  if (!hasSignal && hasConstraint) {
    const fits = ctx.budget ? ` that come in under ${rupees(ctx.budget)}` : '';
    const quick = ctx.maxEta ? ` and arrive in about ${ctx.maxEta} minutes` : '';
    const offered = await offerOptions(`A few ${dietWord} places${fits}${quick}`);
    if (offered) return offered;
  }

  if (!hasSignal) {
    // If the opening question has already been asked, asking it again is the loop
    // that made the app look broken. Offer something concrete instead.
    if (prior.askedOpening) {
      const offered = await offerOptions(`Still happy to sort it out - here are a few ${dietWord} places`);
      if (offered) return offered;
    }
    const prefs = profile?.city ? ` in ${profile.city}` : '';
    const avoid = avoidText ? ` and clear of ${avoidText}` : '';
    return {
      reply: `Happy to. What are you in the mood for${prefs} - something spicy, a biryani, a light salad, or a dessert? I will keep it ${dietWord}${avoid}.`,
      calls,
      asked: true,
    };
  }

  // 4. Search.
  const searchArgs = {
    cuisine: ctx.cuisine ?? undefined,
    query: ctx.restaurantName ?? undefined,
    max_price: ctx.budget ?? undefined,
    max_eta_minutes: ctx.maxEta ?? undefined,
    diet,
    exclude_allergens: allergens,
  };
  let search = await run('search_restaurants', searchArgs);

  if (!search.restaurants?.length && ctx.restaurantName && ctx.restaurantFromPhrase) {
    // Named restaurant that does not exist in this city: say so, do not invent one.
    return {
      reply: `I could not find "${ctx.restaurantName}" in ${profile.city}. Twiggy has 20 restaurants there - want me to search by cuisine instead?`,
      calls,
      asked: true,
    };
  }
  if (!search.restaurants?.length && ctx.restaurantName) {
    return {
      reply: `I could not find a restaurant called "${ctx.restaurantName}" in ${profile.city}. Tell me a cuisine, a dish or a budget and I will find something.`,
      calls,
      asked: true,
    };
  }
  if (!search.restaurants?.length) {
    // Retry without the budget so a tight budget does not become a dead end.
    search = await run('search_restaurants', { cuisine: ctx.cuisine ?? undefined, query: ctx.restaurantName ?? undefined, diet });
    if (!search.restaurants?.length) {
      // Still nothing. Say why, and offer something safe rather than a shrug:
      // "no results" is useless to a user who is hungry.
      const wider = await run('search_restaurants', { diet });
      const avoided = allergens.length ? allergens : (profile.allergens ?? []);
      // Say the true reason. "Everything carries peanuts" and "this city has no
      // Biryani restaurant" are different problems with different next steps, and
      // blaming the diet for a missing cuisine is just wrong.
      const reason = avoided.length
        ? `everything that matched carries ${avoided.map((a) => a.replace('_', ' ')).join(' or ')}`
        : ctx.cuisine
          ? `${profile.city} has no ${ctx.cuisine} restaurant in the catalogue`
          : ctx.dishWord
            ? `nothing in ${profile.city} serves ${ctx.dishWord}`
            : 'nothing there fits your diet';
      const allergyLine = avoided.length ? ' I would rather not guess with an allergy.' : '';
      const alt = wider.restaurants?.[0];
      if (alt) {
        const altMenu = await run('get_menu', { restaurant_id: alt.id });
        const { dish: safe, overBudget } = pickAlternative(altMenu.dishes ?? [], ctx.budget);
        if (safe) {
          return {
            reply: `Nothing matching that in ${profile.city} - ${reason}.${allergyLine} Closest safe alternative is ${safe.name} at ${alt.name}, ${rupees(safe.price)}, about ${safe.eta_minutes} minutes${overBudget ? ` - that is over the ${rupees(ctx.budget)} you mentioned, so tell me if you want to stretch` : ''}. Shall I add that instead?`,
            calls,
            asked: true,
            refused: true,
          };
        }
      }
      return { reply: `Nothing in ${profile.city} fits that - ${reason}.${allergyLine} Want to try a different cuisine?`, calls, asked: true, refused: true };
    }
    return {
      reply: `Nothing ${ctx.cuisine ?? ''} fits ${rupees(ctx.budget)} with your filters. Closest I have is ${search.restaurants[0].name} at about ${rupees(search.restaurants[0].cheapest_matching_dish)} a dish. Want me to go with that?`,
      calls,
      asked: true,
    };
  }

  // 5. Choose a restaurant and read its menu. More than one, because the first
  //    restaurant by rating can be a dead end - everything safe on its menu may be
  //    over the budget, while the next one has a dish that fits. Giving up on the
  //    first is how "a dessert under 150" ends in "nothing fits" with a Rs 134
  //    gulab jamun two doors down.
  const tries = (search.restaurants ?? []).slice(0, 4);
  let chosen = null;
  let blockedNamed = null;
  let cheapestOver = null;
  for (const restaurant of tries) {
    const menu = await run('get_menu', { restaurant_id: restaurant.id });
    if (!menu.ok) continue;

    let candidates = menu.dishes.filter((d) => !d.blocked);
    let namedMissing = null;
    if (ctx.dishWord) {
      const named = candidates.filter((d) => d.name.toLowerCase().includes(ctx.dishWord));
      if (named.length) candidates = named;
      else namedMissing = ctx.dishWord; // asked for a specific dish, it is not available here
    }
    if (ctx.spicy) {
      const spicy = candidates.filter((d) => d.spice_level >= 3);
      if (spicy.length) candidates = spicy;
    }
    // Asked for non-veg, so do not hand back a paneer dish just because it is
    // rated higher.
    if (diet === 'nonveg' && intent.dietStated) {
      const meaty = candidates.filter((d) => String(d.veg_type).toLowerCase() === 'nonveg');
      if (meaty.length) candidates = meaty;
    }
    const beforeBudget = candidates;
    if (ctx.budget) candidates = candidates.filter((d) => fitsBudget(d.price, ctx.qty));
    if (ctx.maxEta) candidates = candidates.filter((d) => d.eta_minutes <= ctx.maxEta);

    if (candidates.length) {
      chosen = { restaurant, dish: candidates.sort((a, b) => b.rating - a.rating || a.price - b.price)[0], namedMissing };
      break;
    }

    // Remember why this one did not work, in case none of them do.
    if (!blockedNamed && ctx.dishWord) {
      const blockedMatch = menu.dishes.filter((d) => d.name.toLowerCase().includes(ctx.dishWord) && d.blocked);
      if (blockedMatch.length) {
        blockedNamed = { dish: blockedMatch[0], alt: menu.dishes.find((d) => !d.blocked && fitsBudget(d.price, ctx.qty)) };
      }
    }
    if (!cheapestOver && beforeBudget.length) {
      cheapestOver = { restaurant, dish: [...beforeBudget].sort((a, b) => a.price - b.price)[0] };
    }
  }

  // A named dish that the guardrails blocked: refuse and offer the alternative.
  if (!chosen && blockedNamed) {
    const why = blockedNamed.dish.blocked_rules.map((r) => r.message).join('; ');
    return {
      reply: `I cannot put ${blockedNamed.dish.name} in: ${why}. ${blockedNamed.alt ? `Closest safe option is ${blockedNamed.alt.name} at ${rupees(blockedNamed.alt.price)} - shall I add that instead?` : 'Nothing else in that search is safe for you, so I would rather not guess.'}`,
      calls,
      asked: true,
      refused: true,
    };
  }

  // Everything that matched is over the budget once delivery and tax are counted.
  if (!chosen && cheapestOver) {
    return {
      reply: `Nothing that matched comes in under ${rupees(ctx.budget)} all in - delivery and tax included. The closest is ${cheapestOver.dish.name} at ${cheapestOver.restaurant.name}, ${rupees(totalFor(cheapestOver.dish.price, ctx.qty))} delivered. Want me to stretch, or look somewhere cheaper?`,
      calls,
      asked: true,
    };
  }

  if (!chosen) {
    return { reply: `${tries[0]?.name ?? 'That restaurant'} has nothing that fits your filters. Want me to look at another restaurant?`, calls, asked: true };
  }

  const { restaurant, dish, namedMissing } = chosen;

  // The user named a dish and it is not on this menu. Never substitute silently:
  // say what happened and offer the alternative, so the choice stays theirs.
  if (namedMissing) {
    const over = ctx.budget && !fitsBudget(dish.price, ctx.qty);
    return {
      reply: `I could not find ${namedMissing} at ${restaurant.name}. The closest safe thing on that menu is ${dish.name} at ${rupees(dish.price)}, about ${dish.eta_minutes} minutes${over ? `, which is over the ${rupees(ctx.budget)} you said` : ''}. Shall I add that instead, or search somewhere else?`,
      calls,
      asked: true,
    };
  }

  const added = await run('add_to_cart', { dish_id: dish.id, qty: ctx.qty });
  if (!added.ok) return { reply: added.error.message, calls };

  const preview = await run('preview_order', { stated_budget: ctx.budget ?? undefined });
  if (!preview.ok) {
    return { reply: `${preview.error.message}. I have not ordered anything.`, calls };
  }

  if (preview.requires_explicit_ack) {
    return {
      reply: `${ctx.qty > 1 ? ctx.qty + ' x ' : ''}${dish.name} from ${restaurant.name} comes to ${rupees(preview.totals.total)} all in. That is a big order - over Rs 2,000. Do you want me to place it?`,
      calls,
      preview,
      asked: true,
      highValue: true,
    };
  }

  return {
    reply: `${ctx.qty > 1 ? ctx.qty + ' x ' : ''}${dish.name} from ${restaurant.name}, ${rupees(preview.totals.total)} delivered in about ${dish.eta_minutes} minutes. Shall I place it?`,
    calls,
    preview,
    asked: true,
  };
}
