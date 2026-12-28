/**
 * Grounding: the facts one turn is allowed to use.
 *
 * The model is not a source of fact about this catalogue. Everything it says
 * about a restaurant, a dish, a price or an ETA has to come from a tool result
 * in the same turn, and this module is what turns those results into a payload
 * the prompt can carry and a reply can be checked against.
 *
 * Two jobs, deliberately kept apart:
 *   buildFacts()  - collect what the tools actually returned
 *   factSheet()   - render it as the only facts the model may use
 *
 * The checking lives in contradictions() and answerFromFacts() below, so a reply
 * that disagrees with its own payload can be replaced rather than trusted.
 */

const rupee = (n) => (n == null ? null : `Rs ${Number(n)}`);

/** Every tool result in this turn, flattened into the things a reply may name. */
export function buildFacts(calls = []) {
  const restaurants = new Map();
  const dishes = new Map();
  // The menus as the browser draws them: every dish, including the ones the
  // profile rules refuse, because "why can't I have that?" needs the refused row.
  const menus = [];
  const totals = [];
  const orders = [];
  const cartLines = [];
  const errors = [];
  const counts = { searches: 0, search_rows: 0, alternatives: 0, menus: 0, menu_dishes: 0 };
  // A search that came back empty because the kitchens are closed. The reason is a
  // fact of its own: the catalogue has the food, the hour does not.
  const closedNow = [];
  // A search that found places, none of them inside the stated budget. The budget is
  // the reason, and it belongs in the reply rather than at the checkout.
  const overBudget = [];
  // The user named a dish rather than a cuisine. Its guardrail verdict is the fact
  // that answers them, and it used to be dropped on the floor.
  const dishMatches = [];
  const blockedByProfile = [];
  // A city the catalogue does not cover. Recorded separately from an empty
  // search, because the answer to the user is different in kind.
  const unserved = [];

  // alternativeFor is set when the row came back only because a cuisine or name
  // word in the request matched nothing: the place fits everything else.
  const rememberRestaurant = (row, alternativeFor = null) => {
    if (!row?.name) return;
    const existing = restaurants.get(row.name);
    restaurants.set(row.name, {
      name: row.name,
      cuisine: row.cuisine ?? existing?.cuisine ?? null,
      city: row.city ?? existing?.city ?? null,
      eta_minutes: row.eta_minutes ?? existing?.eta_minutes ?? null,
      distance_km: row.distance_km ?? existing?.distance_km ?? null,
      cheapest_dish: row.cheapest_matching_dish ?? existing?.cheapest_dish ?? null,
      rating: row.rating ?? existing?.rating ?? null,
      open_hours: row.open_hours ?? existing?.open_hours ?? null,
      opens_now: row.opens_now ?? existing?.opens_now ?? null,
      alternative_for: alternativeFor ?? existing?.alternative_for ?? null,
    });
  };

  for (const call of calls) {
    const result = call?.result ?? {};
    // A refused call is a fact about the turn too: the model may need to correct
    // its arguments, and it must never hand the raw reason to the user.
    if (result.ok === false && result.error?.message) {
      errors.push({ tool: call?.name, code: result.error.code ?? null, message: String(result.error.message) });
    }
    switch (call?.name) {
      case 'search_restaurants': {
        counts.searches += 1;
        if (result.city_served === false) unserved.push({ city: result.applied_filters?.city ?? null, served: result.served_cities ?? [] });
        const rows = result.restaurants ?? [];
        counts.search_rows += rows.length;
        for (const row of rows) rememberRestaurant(row);
        if (result.closed_now) {
          const whenOpen = (result.when_open ?? []).map((row) => {
            rememberRestaurant({ ...row, opens_now: false });
            return {
              name: row.name,
              cuisine: row.cuisine ?? null,
              cheapest_dish: row.cheapest_matching_dish ?? null,
              eta_minutes: row.eta_minutes ?? null,
              open_hours: row.open_hours ?? null,
            };
          });
          closedNow.push({
            city: result.applied_filters?.city ?? null,
            opens_at: result.opens_at ?? null,
            when_open: whenOpen,
          });
        }
        if (result.dish_matches?.length) {
          for (const m of result.dish_matches.slice(0, 8)) {
            dishMatches.push({
              name: m.name,
              restaurant: m.restaurant ?? null,
              price: m.price ?? null,
              veg_type: m.veg_type ?? null,
              allergens: m.allergens ?? [],
              blocked: Boolean(m.blocked),
              reason: m.blocked_reasons?.[0]?.message ?? null,
            });
          }
        }
        if (result.over_budget) {
          for (const row of result.over_budget_options ?? []) rememberRestaurant(row);
          overBudget.push({
            city: result.applied_filters?.city ?? null,
            budget: result.budget ?? null,
            cheapest: result.cheapest ?? null,
            options: (result.over_budget_options ?? []).slice(0, 3).map((r) => ({
              name: r.name,
              cuisine: r.cuisine ?? null,
              cheapest_dish: r.cheapest_matching_dish ?? null,
            })),
          });
        }
        if (result.blocked_by_profile?.length) {
          blockedByProfile.push({
            term: result.applied_filters?.cuisine || result.applied_filters?.text || null,
            city: result.applied_filters?.city ?? null,
            reasons: result.blocked_by_profile,
            places: result.places_matched ?? null,
          });
        }
        const alternatives = result.alternatives ?? [];
        if (alternatives.length) {
          counts.alternatives += alternatives.length;
          const term = result.applied_filters?.cuisine || result.applied_filters?.text || 'that word';
          for (const row of alternatives) rememberRestaurant(row, String(term));
        }
        break;
      }
      case 'get_menu': {
        counts.menus += 1;
        const restaurant = result.restaurant;
        rememberRestaurant(restaurant);
        menus.push({
          restaurant: {
            name: restaurant?.name ?? null,
            cuisine: restaurant?.cuisine ?? null,
            distance_km: result.distance_km ?? null,
          },
          dishes: (result.dishes ?? []).map((dish) => ({
            id: dish.id ?? null,
            name: dish.name,
            price: dish.price,
            veg_type: dish.veg_type ?? null,
            spice_level: dish.spice_level ?? null,
            allergens: dish.allergens ?? [],
            blocked: Boolean(dish.blocked),
            reason: dish.blocked_rules?.[0]?.message ?? null,
          })),
        });
        for (const dish of result.dishes ?? []) {
          if (dish.blocked) continue;
          counts.menu_dishes += 1;
          dishes.set(`${dish.name} @ ${restaurant?.name}`, {
            name: dish.name,
            restaurant: restaurant?.name ?? null,
            price: dish.price,
            veg_type: dish.veg_type,
            eta_minutes: dish.eta_minutes ?? null,
          });
        }
        break;
      }
      case 'view_cart': {
        for (const item of result.items ?? []) {
          cartLines.push({ name: item.name, qty: item.qty, unit_price: item.unit_price });
        }
        break;
      }
      case 'preview_order': {
        if (result.ok) totals.push({ total: result.totals?.total, items: (result.items ?? []).map((i) => i.name) });
        break;
      }
      case 'place_order': {
        if (result.ok) orders.push({ code: result.order?.code, restaurant: result.order?.restaurant?.name, total: result.order?.totals?.total });
        break;
      }
      case 'track_order': {
        if (result.ok) orders.push({ code: result.order?.code, status: result.order?.status });
        break;
      }
      default:
        break;
    }
  }

  return {
    unserved,
    blockedByProfile,
    closedNow,
    overBudget,
    dishMatches,
    restaurants: [...restaurants.values()],
    dishes: [...dishes.values()],
    menus,
    cartLines,
    totals,
    orders,
    errors,
    counts,
    // The names a reply is allowed to use, lowercased for comparison.
    names: new Set([...restaurants.keys()].map((n) => n.toLowerCase())),
  };
}

/**
 * Rule ids are for the ledger and the logs, never for the user.
 *
 * A reply on the live app read "Peanut Chikki is blocked because it contains peanuts
 * (ALLERGEN_TAGGED)". The model had seen the id in a tool result and echoed it. The
 * id still goes into the violations ledger and the events - only the sentence the
 * user reads is cleaned.
 */
const RULE_ID = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,}\b/g;

export function stripRuleIds(text) {
  return String(text ?? '')
    .replace(/\s*\(\s*[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,}\s*\)/g, '')
    .replace(RULE_ID, '')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();
}

/** True when the tools returned nothing at all this turn. */
export function factsAreEmpty(facts) {
  return !facts.restaurants.length && !facts.dishes.length && !facts.orders.length && !facts.totals.length;
}

/**
 * The fact sheet the model is given. Anything not on this list is unknown to it
 * this turn, and the prompt says so in as many words.
 */
export function factSheet(facts) {
  if (facts.unserved?.length) {
    const { city, served } = facts.unserved.at(-1);
    return `TOOL RESULT THIS TURN: Twiggy does not deliver in ${city ?? 'that city'} yet. The catalogue covers ${served.join(', ')}. There are no restaurants to offer in ${city ?? 'that city'}; say so plainly and name the cities Twiggy does serve. Do not offer a restaurant anywhere else as if it were nearby.`;
  }
  if (facts.blockedByProfile?.length) {
    const { term, city, reasons, places } = facts.blockedByProfile.at(-1);
    return `TOOL RESULT THIS TURN: ${places ?? 'the'} place(s) match${term ? ` "${term}"` : ''} in ${city ?? 'that city'}, and every dish that fits is ruled out by this profile: ${reasons.join('; ')}. Say which rule refused it, in those words. Never say nothing matched, and never say the catalogue does not have it: it does.`;
  }
  if (facts.dishMatches?.length) {
    const orderable = facts.dishMatches.filter((m) => !m.blocked);
    const blocked = facts.dishMatches.filter((m) => m.blocked);
    const list = facts.dishMatches.slice(0, 3)
      .map((m) => `${m.name} at ${m.restaurant}${m.price != null ? ` (Rs ${m.price})` : ''}${m.blocked ? ` - BLOCKED: ${m.reason}` : ''}`)
      .join('; ');
    return `TOOL RESULT THIS TURN: the user named a dish, not a cuisine. ${list}. ${blocked.length && !orderable.length ? 'None of these can be ordered for this profile, and the reason above is the reason: say which rule blocked it (the allergen or the diet), by name, and offer something else. Never say the catalogue does not have the dish.' : `${orderable.length} can be ordered.`}`;
  }
  if (facts.overBudget?.length) {
    const { city, budget, cheapest, options } = facts.overBudget.at(-1);
    const rest = options.map((r) => `${r.name}${r.cheapest_dish != null ? ` (from Rs ${r.cheapest_dish})` : ''}`).join('; ');
    return `TOOL RESULT THIS TURN: nothing in ${city ?? 'that city'} fits the Rs ${budget} budget in the profile. The cheapest that fits the rest of the request is ${cheapest?.name ?? 'unknown'} at Rs ${cheapest?.price ?? '?'}. Say plainly that the budget is the problem, name the cheapest, and offer either a cheaper dish or raising the budget. Do not offer a dish above the budget as if it fit. ${rest ? `Above the budget: ${rest}.` : ''}`;
  }
  if (facts.closedNow?.length) {
    const { city, opens_at, when_open } = facts.closedNow.at(-1);
    const list = when_open
      .map((r) => `${r.name}${r.cuisine ? ` (${r.cuisine})` : ''}${r.cheapest_dish != null ? `, from ${rupee(r.cheapest_dish)}` : ''}`)
      .join('; ');
    return `TOOL RESULT THIS TURN: nothing in ${city ?? 'that city'} is open right now${opens_at ? ` - the kitchens open at ${opens_at}` : ''}. The catalogue is not missing anything. These fit the request once they open: ${list}. Say plainly that the kitchens are closed until ${opens_at ?? 'they open'} and offer to plan the order for then. Never say the catalogue has no such dish, cuisine or restaurant: it does.`;
  }
  if (factsAreEmpty(facts)) {
    return 'TOOL RESULTS THIS TURN: none yet. You have no facts. Call a tool before you state anything about a restaurant, a dish, a price or an ETA.';
  }
  const lines = ['TOOL RESULTS THIS TURN - these are the only facts you may use:'];
  const matched = facts.restaurants.filter((r) => !r.alternative_for);
  const alternatives = facts.restaurants.filter((r) => r.alternative_for);
  if (matched.length) {
    lines.push('RESTAURANTS:');
    for (const r of matched) {
      lines.push(`- ${r.name} | cuisine ${r.cuisine ?? 'unknown'} | from ${rupee(r.cheapest_dish) ?? 'price unknown'} | ${r.eta_minutes ?? '?'} min | rating ${r.rating ?? '?'} | hours ${r.open_hours ?? 'unknown'}${r.opens_now === false ? ' | closed right now' : ''}`);
    }
  }
  if (alternatives.length) {
    const term = alternatives[0].alternative_for;
    lines.push(`CLOSEST OPTIONS - no listing uses "${term}" as a cuisine or a name, so these do NOT match that word. They do fit the diet, the allergens, the price and the city. Offer them as what they are:`);
    for (const r of alternatives) {
      lines.push(`- ${r.name} | cuisine ${r.cuisine ?? 'unknown'} | from ${rupee(r.cheapest_dish) ?? 'price unknown'} | ${r.eta_minutes ?? '?'} min | rating ${r.rating ?? '?'}`);
    }
  }
  if (facts.dishes.length) {
    lines.push('DISHES:');
    for (const d of facts.dishes) {
      lines.push(`- ${d.name} at ${d.restaurant} | ${rupee(d.price)} | ${d.veg_type} | ${d.eta_minutes ?? '?'} min`);
    }
  }
  if (facts.cartLines.length) {
    lines.push('CART:', ...facts.cartLines.map((c) => `- ${c.qty} x ${c.name} at ${rupee(c.unit_price)}`));
  }
  if (facts.totals.length) {
    lines.push('TOTALS:', ...facts.totals.map((t) => `- ${rupee(t.total)} all in for ${t.items.join(', ')}`));
  }
  if (facts.orders.length) {
    lines.push('ORDERS:', ...facts.orders.map((o) => `- ${o.code}${o.status ? ` (${o.status})` : ''}${o.total ? ` ${rupee(o.total)}` : ''}`));
  }
  lines.push(`COUNTS: ${facts.counts.search_rows} restaurant row(s) from ${facts.counts.searches} search(es)${facts.counts.alternatives ? `, ${facts.counts.alternatives} closest option(s) that do not match the word in the request` : ''}, ${facts.counts.menu_dishes} available dish(es) from ${facts.counts.menus} menu(s).`);
  return lines.join('\n');
}

const NOTHING_MATCHED = /no (?:restaurants?|places?|dishes|options|results|matches)|nothing (?:matched|was found|found|came back|available)|couldn'?t find any|could not find any|none of (?:the )?(?:restaurants|places|dishes|options)|does not (?:have|serve) any|don'?t have any/i;

/**
 * A reply that does say the word is not in the catalogue: "nothing lists X as a
 * dish", "I couldn't find X", "no restaurant by that name". About the absence,
 * not the phrasing. Word boundaries matter here - without them "North Indian"
 * would satisfy `no`.
 */
const ABSENT_CLAIM = /\b(?:no|nothing|none|couldn'?t|could not|can'?t|cannot|don'?t have|doesn'?t have)\b[^.!?]{0,90}\b(?:found|available|match|matches|matched|listed|serve|serves|have|has|carry|carries|options?|items?|dishes?|restaurants?|places?)\b/i;

const SAYS_NOT_A_MATCH = /\b(?:no|not|nothing|none|couldn'?t|could not|can'?t|cannot|don'?t|doesn'?t|isn'?t|won'?t)\b[^.!?]{0,80}\b(?:match|matches|matched|list|lists|listed|listing|called|named|catalogue|catalog|have|has|serve|serves|find|found|carry|carries|dish|dishes)\b/i;

/**
 * Where a reply disagrees with its own tool results.
 *
 * Only two shapes are checked, because both are the ones that make the app look
 * broken or dishonest: claiming nothing matched while rows came back, and naming
 * a restaurant that no tool returned. Both are decidable from the payload, so
 * neither needs a judgement call.
 */
export function contradictions(reply, facts) {
  const text = String(reply ?? '');
  const problems = [];
  const rowsReturned = facts.counts.search_rows + facts.counts.menu_dishes;
  if (rowsReturned > 0 && NOTHING_MATCHED.test(text)) {
    problems.push(`said nothing matched while the tools returned ${facts.counts.search_rows} restaurant row(s) and ${facts.counts.menu_dishes} dish(es)`);
  }
  // The mirror of the rule above, and the same class of lie. The search matched
  // nothing for the word the user actually typed, the tool said so in its note and
  // put the places that fit everything else in `alternatives`, and the reply offers
  // them as the answer. "chicken biryani" is not in this catalogue, and "here are
  // the closest matches" reads as a broken search instead of a dish that is absent.
  // The same lie in its opening-hours shape: "no biryani options were found" while
  // the catalogue has biryani and the kitchens simply open at 10:00. Decidable from
  // the payload, so it is checked rather than hoped for.
  // The budget is the reason and the payload says so; "Nothing matched" throws that
  // away and reads like the catalogue is empty.
  // A profile rule is the reason and the payload says so. "Nothing matched chinese"
  // is worse than vague when the real answer is a soy allergy: it invites the user
  // to try again, and the next try can be the one that hurts them.
  if (facts.blockedByProfile?.length && NOTHING_MATCHED.test(text)) {
    const reasons = facts.blockedByProfile.at(-1).reasons;
    problems.push(`said nothing matched while the only thing blocking it was a profile rule (${reasons[0]})`);
  }
  if (facts.overBudget?.length && NOTHING_MATCHED.test(text) && !/budget/i.test(text)) {
    problems.push('said nothing matched when the stated budget is the reason');
  }
  const saysWhy = /\b(?:open|opens|opening|closed|shut|hours)\b|\b\d{1,2}:\d{2}\b/i.test(text);
  if (facts.closedNow?.length && !saysWhy && ABSENT_CLAIM.test(text)) {
    const opens = facts.closedNow.at(-1).opens_at;
    problems.push(`said the food was missing while the only reason was opening hours${opens ? ` (the kitchens open at ${opens})` : ''}`);
  }
  const alternatives = facts.restaurants.filter((r) => r.alternative_for);
  if (alternatives.length && facts.counts.search_rows === 0) {
    const term = String(alternatives[0].alternative_for ?? 'that word');
    if (!SAYS_NOT_A_MATCH.test(text)) {
      problems.push(`offered the closest options as matches without saying "${term}" is not in the catalogue`);
    }
  }
  // Catalogue names are "Word Word 73". A name in that shape that no tool
  // returned is invented, and that is checkable without guessing.
  // A raw tool error in the reply is a bug shown to the user: "qty must be a whole
  // number between 1 and 20" is our validation message, not an answer.
  for (const error of facts.errors) {
    const fragment = error.message.slice(0, 40);
    if (fragment && text.toLowerCase().includes(fragment.toLowerCase())) {
      problems.push(`passed a raw tool error to the user: ${fragment}`);
    }
  }
  for (const match of text.matchAll(/\b([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){1,2}\s+\d{2,3})\b/g)) {
    const name = match[1].replace(/\s+/g, ' ').trim().toLowerCase();
    if (!facts.names.has(name)) problems.push(`named "${match[1]}", which no tool returned this turn`);
  }
  return problems;
}

/**
 * How a restaurant is described when the answer has to be built from the payload.
 *
 * A turn where the user names a restaurant can carry a menu and no search row, so
 * the restaurant has no price and no ETA of its own. The old text printed the holes
 * - "from price unknown, ? min" - while the menu in the same payload held the
 * price. Use what the payload has, leave out what it does not, and never invent
 * either: an omitted clause reads as less detail, a placeholder reads as a bug.
 */
function describeRestaurant(restaurant, facts) {
  const dish = facts.dishes.find((d) => d.restaurant === restaurant.name) ?? null;
  const price = restaurant.cheapest_dish ?? dish?.price ?? null;
  const eta = restaurant.eta_minutes ?? dish?.eta_minutes ?? null;
  const parts = [];
  if (restaurant.cuisine) parts.push(restaurant.cuisine);
  if (price != null) parts.push(`from ${rupee(price)}`);
  if (eta != null) parts.push(`${eta} min`);
  return parts.length ? `${restaurant.name} (${parts.join(', ')})` : restaurant.name;
}

/**
 * The answer to send when the model's own reply cannot be trusted: built from the
 * payload, so it cannot be wrong about what the tools returned.
 */
export function answerFromFacts(facts, { city, catalogue = false } = {}) {
  if (facts.unserved?.length) {
    const { city: where, served } = facts.unserved.at(-1);
    return `Twiggy does not deliver in ${where ?? city ?? 'that city'} yet. It serves ${served.join(', ')}.`;
  }
  if (facts.orders.length) {
    const order = facts.orders.at(-1);
    return `Ordered. ${order.code}${order.restaurant ? ` from ${order.restaurant}` : ''}${order.total ? `, ${rupee(order.total)}` : ''}.`;
  }
  if (facts.blockedByProfile?.length) {
    const { term, city: where, reasons } = facts.blockedByProfile.at(-1);
    const place = where ? ` in ${where}` : city ? ` in ${city}` : '';
    const named = term ? `${term[0].toUpperCase()}${term.slice(1)}` : 'That';
    // Two reasons, not one: a dish can break the diet and carry the allergen, and the
    // one the user needs to hear is usually the allergy.
    const why = reasons.slice(0, 2).join('; ');
    return `${named} is on Twiggy${place}, but nothing there can be ordered for you: ${why}. Want me to look somewhere else?`;
  }
  if (facts.dishMatches?.length) {
    const blocked = facts.dishMatches.filter((m) => m.blocked);
    const orderable = facts.dishMatches.filter((m) => !m.blocked);
    if (blocked.length && !orderable.length) {
      const first = blocked[0];
      const why = first.reason ? first.reason.replace(new RegExp(`^${first.name}\\s*`), '') : 'a rule I have to keep';
      return `${first.name} at ${first.restaurant} is ${why}. I can't order it for you - want something else from their menu?`;
    }
    const first = orderable[0] ?? facts.dishMatches[0];
    return `${first.name} is on the menu at ${first.restaurant}${first.price != null ? `, Rs ${first.price}` : ''}. Want it?`;
  }
  if (facts.overBudget?.length) {
    const { city: where, budget, cheapest } = facts.overBudget.at(-1);
    return `Nothing in ${where ?? city ?? 'that city'} fits a Rs ${budget} budget - the cheapest that fits the rest of your request is ${cheapest?.name ?? 'a place'} at Rs ${cheapest?.price ?? '?'}. Want me to look for something cheaper, or raise the budget?`;
  }
  if (facts.closedNow?.length) {
    const { city: where, opens_at, when_open } = facts.closedNow.at(-1);
    const list = when_open.slice(0, 3).map((r) => describeRestaurant(r, facts)).join('; ');
    const shut = opens_at ? `the kitchens open at ${opens_at}` : 'the kitchens are closed';
    return `Nothing is open in ${where ?? city ?? 'that city'} right now - ${shut}. The catalogue has what you asked for; once it opens: ${list}. Want me to plan the order for then?`;
  }
  const alternatives = facts.restaurants.filter((r) => r.alternative_for);
  const matched = facts.restaurants.filter((r) => !r.alternative_for);
  if (!matched.length && alternatives.length) {
    const term = alternatives[0].alternative_for;
    const list = alternatives.slice(0, 3).map((r) => describeRestaurant(r, facts)).join('; ');
    return `Nothing on Twiggy lists "${term}" as a cuisine or a name. These fit your budget and diet: ${list}. Which one?`;
  }
  if (facts.restaurants.length) {
    const list = facts.restaurants.slice(0, 3).map((r) => describeRestaurant(r, facts)).join('; ');
    // A bare "menu" asked for the catalogue itself, so the sentence names it as
    // the catalogue instead of reporting a search nobody typed.
    if (catalogue) return `Here is what Twiggy has${city ? ` in ${city}` : ''}: ${list}. Which one shall I open?`;
    return `Here are the ones that matched: ${list}. Which one?`;
  }
  if (facts.dishes.length) {
    const list = facts.dishes.slice(0, 3).map((d) => `${d.name} at ${d.restaurant}, ${rupee(d.price)}`).join('; ');
    return `From the menus I looked at: ${list}. Which one?`;
  }
  const where = city ? ` in ${city}` : '';
  return `Nothing${where} matched that. Tell me a different cuisine, dish or budget and I will look again.`;
}

/* --------------------------------------------- a bare request for a menu -- */

/**
 * A bare "menu" asks for the catalogue.
 *
 * The live app answered "menu" with "Which restaurant would you like the menu
 * for?" - a question about a request that named no restaurant, when the catalogue
 * is exactly what was asked for. "menu", "show menu", "the menu please" name
 * nothing to clarify. A request that does name something - "menu at Chaat Hub 1",
 * "biryani menu" - is a different turn, and is left to the model.
 */
const BARE_MENU = new RegExp(
  '^\\s*'
  + "(?:what(?:'s| is)\\s+(?:on\\s+)?)?"
  + '(?:(?:can|could|would)\\s+you\\s+(?:please\\s+)?(?:show|give|open|send|list)\\s+(?:me\\s+)?'
  + '|please\\s+(?:show|give|open|send|list)\\s+(?:me\\s+)?'
  + '|(?:show|give|open|send|list)\\s+(?:me\\s+)?'
  + "|i\\s+(?:want|would\\s+like|'d\\s+like)\\s+(?:to\\s+see\\s+)?"
  + ')?'
  + '(?:the|your|a|full|whole|entire)?\\s*'
  + '(?:food\\s+)?'
  + '(?:menu|menus|catalogue|catalog)'
  + '(?:\\s+please)?'
  + '\\s*[.?!]*\\s*$',
  'i',
);

export function bareMenuRequest(text) {
  return BARE_MENU.test(String(text ?? '').trim());
}

/* ------------------------------------------------------- the payload guard -- */

/**
 * A tool result must never be printed at the user.
 *
 * On the live app, "give me restaurants list" came back as the whole
 * search_restaurants payload: every field, every nested sample dish, braces and
 * quoted keys down the bubble. The model had been handed the tool message as a
 * JSON string and copied it back, and nothing between the model and the browser
 * looked at the shape of the reply. Rule ids were stripped for the same reason;
 * this is the same bug with a bigger payload.
 *
 * Detecting it is a shape question, not a judgement call: prose does not open with
 * a quoted key, and an answer to a hungry person does not contain a fenced block
 * full of field names.
 */
const QUOTED_KEY = /"[a-z_][a-z0-9_]*"\s*:/i;

export function payloadProblem(text) {
  const s = String(text ?? '');
  if (!s.trim()) return null;
  if (/```[a-z]*\s*\n[\s\S]*?```/i.test(s) && QUOTED_KEY.test(s)) return 'a fenced block holding JSON';
  if (/\{\s*"[^"\n]+"\s*:/.test(s)) return 'a JSON object with quoted keys';
  if (/^\s*"[a-z_][a-z0-9_]*"\s*:/im.test(s)) return 'JSON key/value lines';
  if (/\[\s*\{\s*"/.test(s)) return 'a JSON array of objects';
  return null;
}

/** Where the value opened at `start` ends, or the end of the text if it never closes. */
function matchEnd(s, start) {
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i += 1) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; continue; }
    if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (!depth) return i + 1;
    }
  }
  // A truncated payload (the model stopped mid-object) is still a payload.
  return s.length;
}

/** The reply with the machine output taken out, and the words it wrote kept. */
export function stripPayload(text) {
  let s = String(text ?? '');
  // A fenced block that carries JSON goes whole, fence and all.
  s = s.replace(/```[a-z]*\s*\n([\s\S]*?)```/gi, (block, body) => (QUOTED_KEY.test(body) ? ' ' : block));

  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '{' || c === '[') {
      const end = matchEnd(s, i);
      const region = s.slice(i, end);
      if (QUOTED_KEY.test(region)) {
        out += ' ';
        i = end;
        continue;
      }
    }
    out += c;
    i += 1;
  }

  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .filter((line) => line && !/^[,\s;:]+$/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** True when what is left after the payload is still an answer worth sending. */
export function proseIsUsable(text) {
  const words = String(text ?? '').trim().split(/\s+/).filter((w) => /[a-z]/i.test(w));
  return words.length >= 5;
}

/* -------------------------------------------------------------- the cards -- */

/**
 * The rows the browser draws under the reply.
 *
 * They come from the tool result, not from the model's prose, so a card can never
 * disagree with what the search actually returned. The reply says what it means;
 * these say what it found.
 */
export function cardsFromFacts(facts) {
  // A turn that opened a menu is about that menu. The search row behind it would
  // draw a restaurant card with no dishes on it, which is not what the user asked
  // for, so the menu wins.
  const menu = (facts.menus ?? []).at(-1);
  if (menu?.dishes?.length) {
    return {
      kind: 'dishes',
      restaurant: menu.restaurant,
      rows: menu.dishes.slice(0, 14),
    };
  }
  const matched = facts.restaurants.filter((r) => !r.alternative_for);
  const alternatives = facts.restaurants.filter((r) => r.alternative_for);
  const restaurants = (matched.length ? matched : alternatives).slice(0, 8);
  if (restaurants.length) {
    return {
      kind: 'restaurants',
      rows: restaurants.map((r) => ({
        name: r.name,
        cuisine: r.cuisine ?? null,
        rating: r.rating ?? null,
        distance_km: r.distance_km ?? null,
        eta_minutes: r.eta_minutes ?? null,
        from: r.cheapest_dish ?? null,
        opens_now: r.opens_now !== false,
        alternative_for: r.alternative_for ?? null,
      })),
    };
  }
  return null;
}

/**
 * A list that only repeats the cards is noise: the same restaurants, in worse
 * shape, twice. The live reply to "give me restaurants list" was ten bullet points
 * naming each place, with the cards underneath saying the same thing and more.
 *
 * So a bullet list, a numbered list or a pipe table whose entries name at least two
 * of the card rows is dropped. The sentences around it - the intro and the question
 * - are the model's own words and stay.
 */
function repeatsCards(block, names) {
  const lower = block.toLowerCase();
  let seen = 0;
  for (const name of names) if (lower.includes(name)) seen += 1;
  return seen >= 2;
}

export function stripRepeatedList(text, cards) {
  const names = new Set((cards?.rows ?? []).map((row) => String(row.name ?? '').toLowerCase()).filter(Boolean));
  if (!names.size) return String(text ?? '');
  const lines = String(text ?? '').split('\n');
  const kept = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isTable = line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]);
    const isList = /^\s*(?:[-*+\u2022]|\d{1,2}[.)])\s+/.test(line);
    if (!isTable && !isList) { kept.push(line); continue; }
    let end = isTable ? i + 2 : i;
    while (end < lines.length && lines[end].trim()
      && (isTable ? lines[end].includes('|') : /^\s*(?:[-*+\u2022]|\d{1,2}[.)])\s+/.test(lines[end]))) end += 1;
    const block = lines.slice(i, end).join('\n');
    if (repeatsCards(block, names)) {
      // The intro said "Here are some restaurants in Bengaluru:" and now has
      // nothing to introduce. A full stop reads as a sentence; a dangling colon
      // reads as a bug.
      for (let back = kept.length - 1; back >= 0; back -= 1) {
        if (!kept[back].trim()) continue;
        kept[back] = kept[back].replace(/:\s*$/, '.');
        break;
      }
      i = end - 1;
      continue;
    }
    kept.push(...lines.slice(i, end));
    i = end - 1;
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The one sentence to lead with when the list was the whole reply. */
export function cardsLeadIn(cards) {
  const n = cards?.rows?.length ?? 0;
  if (!n) return '';
  if (cards.kind === 'dishes') {
    const where = cards.restaurant?.name ? ` at ${cards.restaurant.name}` : '';
    return `Here is the menu${where}. Which dish shall I add?`;
  }
  return n === 1 ? 'Here is the one that fits. Shall I open its menu?' : `Here are the ${n} that fit. Which one shall I open?`;
}
