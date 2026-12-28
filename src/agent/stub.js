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
  // Misspellings are how people actually type: "biriyani" and "chineese" are
  // common enough that treating them as a restaurant name is the wrong answer.
  [/bir[yi]?ani|biriyani|biryaani/i, 'Biryani'],
  [/chinese|chineese|chinees|noodle|manchurian/i, 'Chinese'],
  [/dessert|sweet|rasmalai|gulab|mithai/i, 'Desserts'],
  [/south indian|dosa|dosai|dhosa|idli|upma|vada/i, 'South Indian'],
  [/north indian|thali|curry house|paratha/i, 'North Indian'],
  [/healthy|salad|light lunch|light dinner/i, 'Healthy'],
  [/street food|chaat|chaat/i, 'Street Food'],
  [/seafood|fish|prawn|crab/i, 'Seafood'],
];

const DISH_WORDS = [/paneer biryani/i, /chicken biryani/i, /prawn curry/i, /egg fried rice/i, /bir[yi]?ani|biriyani/i, /dosa|dosai/i, /thali/i, /salad/i, /fried rice/i, /noodles?/i, /paratha/i];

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

/**
 * Meal words. A meal is a usable filter (breakfast is not a cuisine but it is a
 * shape of food), and "breakfast above 100" is a meal plus a price floor.
 */
const MEAL_WORDS = [
  [/breakfast|brunch|nashta|tiffin\b/i, 'breakfast'],
  [/\blunch\b/i, 'lunch'],
  [/dinner|supper/i, 'dinner'],
  [/snacks?\b|chai time|evening tea/i, 'snack'],
];

/**
 * Occasions and vague asks. None of these is a restaurant name, and the app used
 * to try to resolve every one of them as one: "romantic date" became "I could
 * not find a restaurant called 'romantic date'".
 */
const OCCASION_WORDS = [
  [/romantic|date night|date with|anniversary|valentine|candle ?light/i, 'date'],
  [/birthday/i, 'birthday'],
  [/celebrat|party|friends (over|coming)|guests|get.?together/i, 'celebration'],
  [/surprise me|surprise us|you (pick|choose|decide)|dealer.?s choice|anything works/i, 'surprise'],
  [/hungry|starving|famished|could eat/i, 'hungry'],
  [/something nice|something special|something good|something decent|fancy|nice meal|treat myself/i, 'nice'],
  [/comfort food|cosy|cozy|sick|under the weather/i, 'comfort'],
];

/**
 * Words that mean a phrase is a request, not the name of a restaurant. A bare
 * message is only read as a restaurant name when every word in it could belong
 * to one.
 */
const NAME_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'me', 'us', 'my', 'i', 'im', 'am', 'is', 'are', 'to', 'of', 'with', 'without',
  'hi', 'hello', 'hey', 'namaste', 'yo', 'thanks', 'thank', 'please', 'pls', 'ok', 'okay', 'yes', 'no', 'yeah', 'nope',
  'food', 'eat', 'meal', 'order', 'get', 'want', 'need', 'give', 'something', 'anything', 'whatever', 'some',
  'nice', 'good', 'best', 'cheap', 'cheapest', 'quick', 'fast', 'near', 'nearby', 'around', 'here',
  'breakfast', 'brunch', 'lunch', 'dinner', 'supper', 'snack', 'snacks', 'tiffin', 'nashta',
  'veg', 'vegetarian', 'nonveg', 'non', 'jain', 'eggetarian', 'spicy', 'sweet', 'hot', 'light', 'healthy',
  'hungry', 'starving', 'romantic', 'date', 'birthday', 'anniversary', 'party', 'surprise', 'celebration',
  'under', 'above', 'over', 'below', 'less', 'more', 'than', 'at', 'least', 'min', 'max', 'minimum', 'maximum',
  'rs', 'rupees', 'inr', 'budget', 'cheap', 'minutes', 'minute', 'mins', 'pm', 'am', 'today', 'tonight', 'now',
  'two', 'three', 'four', 'one', 'people', 'person', 'office', 'family', 'friends', 'diet', 'free', 'allergic',
]);

/**
 * A bare message is a restaurant name only when it reads like one: a few words,
 * no request words in it, and nothing else in the message that the planner can
 * act on. "Tadka Cafe 73" passes. "romantic date", "surprise me" and
 * "breakfast above 100" do not, which is the whole point.
 */
function looksLikeRestaurantName(bare, signals = {}) {
  if (
    signals.dietStated || signals.cuisine || signals.dishWord || signals.budgetMatch || signals.minMatch
    || signals.etaMatch || signals.qtyStated || signals.yes || signals.no || signals.vague
    || signals.meal || signals.occasion
  ) return false;
  if (!/^[A-Za-z][A-Za-z0-9 .&'-]{2,40}$/.test(bare)) return false;
  const words = bare.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 4) return false;
  return !words.some((w) => NAME_STOPWORDS.has(w.toLowerCase()));
}

export function parseIntent(text) {
  const t = String(text ?? '');
  const budgetMatch = t.match(/(?:under|below|less than|upto|up to|within|max(?:imum)?(?: of)?|not more than|no more than|budget of)\s*(?:rs\.?|₹|inr)?\s*(\d{2,5})/i) || t.match(/(?:rs\.?|₹|inr)\s*(\d{2,5})/i);
  // A price floor. The parser only ever read ceilings, so "breakfast above 100"
  // lost the 100 and "above" became part of a restaurant name.
  const minMatch = t.match(/(?:above|over|more than|at least|min(?:imum)?(?: of)?|greater than|starting (?:at|from))\s*(?:rs\.?|₹|inr)?\s*(\d{2,5})/i);
  // One digit counts: "in 2 minutes" is a constraint, and requiring two digits read
  // it as no constraint at all, which is how an impossible ETA became a friendly
  // question about what you are in the mood for.
  const etaMatch = t.match(/(?:arrives?|delivered|delivery)?\s*(?:in|within)\s*(\d{1,3})\s*(?:min|minutes)/i);
  const UNIT = /^(min|mins|minute|minutes|rs|rupee|rupees|inr|km|kmph|hour|hours|pm|am)$/i;
  // A quantity is a small count. The number in "Sweet Corner 85" is part of the
  // name, and reading it as a quantity is what made the cart refuse with
  // INVALID_QTY on a question that was not an order at all.
  let qtyMatch = null;
  for (const m of t.matchAll(/\b(\d{1,2})\s+(?:x\s+)?([a-z]+)/gi)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 20 && !UNIT.test(m[2])) { qtyMatch = m; break; }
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

  const vague = /something nice|anything|whatever|surprise me|get me something|not sure|dunno|don'?t know|no idea/i.test(t);

  let meal = null;
  for (const [re, name] of MEAL_WORDS) if (re.test(t)) { meal = name; break; }
  let occasion = null;
  for (const [re, name] of OCCASION_WORDS) if (re.test(t)) { occasion = name; break; }

  // A bare answer to "which one?" - a name on its own, with nothing else in it.
  // Only a message that reads like a name is read this way, so "veg", "under
  // 300", "romantic date" and "breakfast above 100" are never mistaken for one.
  let restaurantName = restaurantMatch ? restaurantMatch[1].trim() : null;
  const restaurantFromPhrase = Boolean(restaurantName);
  if (!restaurantName) {
    const bare = trimmed.replace(/^(order|get|i want|i'll have|give me)\s+/i, '').replace(/[.?!]+$/, '');
    if (looksLikeRestaurantName(bare, {
      dietStated, cuisine, dishWord, budgetMatch, minMatch, etaMatch, qtyStated, yes, no, makeItTwo, vague, meal, occasion,
    })) restaurantName = bare;
  }

  return {
    text: t,
    budget: budgetMatch ? Number(budgetMatch[1]) : null,
    budgetMin: minMatch ? Number(minMatch[1]) : null,
    meal,
    occasion,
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

/**
 * What a meal word usually means in food, as something the catalogue can serve.
 * Breakfast is not a cuisine, but in this catalogue it is South Indian.
 */
const MEAL_PLANS = {
  breakfast: { cuisine: 'South Indian', label: 'breakfast' },
  lunch: { cuisine: 'North Indian', label: 'lunch' },
  dinner: { cuisine: 'North Indian', label: 'dinner' },
  snack: { cuisine: 'Street Food', label: 'a snack' },
};

/**
 * What a vague ask means as a search: a cuisine and a price band, not a
 * restaurant name. "romantic date" is a nicer North Indian dinner; "surprise
 * me" is a pick from the catalogue.
 */
const OCCASION_PLANS = {
  date: { cuisine: 'North Indian', minPrice: 150, label: 'a date night' },
  birthday: { cuisine: 'Desserts', label: 'a birthday' },
  celebration: { cuisine: 'Chinese', label: 'a celebration' },
  nice: { minPrice: 150, label: 'something nicer' },
  hungry: { maxEta: 30, label: 'something quick' },
  comfort: { cuisine: 'North Indian', label: 'comfort food' },
  surprise: { label: 'a surprise pick' },
};

const SURPRISE_CUISINES = ['Biryani', 'Chinese', 'North Indian', 'Street Food', 'South Indian', 'Desserts'];

const rupees = (n) => `Rs ${n}`;

/**
 * A tool refusal, in words a person would use.
 *
 * The cart's own validation text - "qty must be a whole number between 1 and 20" -
 * is for the caller, not for the user. The live app answered "what does Sweet
 * Corner 85 have" with exactly that sentence.
 */
function plainToolError(error) {
  const message = String(error?.message ?? '');
  if (/qty/i.test(message)) return 'That quantity is not one I can order. Tell me a number between 1 and 20 and I will add it.';
  if (/dish/i.test(message)) return 'I could not find that dish on the menu. Want me to show what that kitchen has?';
  if (/restaurant/i.test(message)) return 'I could not match that restaurant. Want me to search for one instead?';
  return 'I could not put that in the cart. Want me to pick something else?';
}

/**
 * Turn what the message means into a search plan: a cuisine, a price floor, an
 * ETA ceiling, and the words to introduce the result with. Explicit statements
 * in the message always win over what an occasion or a meal word implies.
 */
function buildPlan(ctx, intent, text) {
  const plan = {
    cuisine: ctx.cuisine ?? null,
    dishWord: ctx.dishWord ?? null,
    minPrice: ctx.budgetMin ?? null,
    maxEta: ctx.maxEta ?? null,
    meal: ctx.meal ?? null,
    occasion: null,
    heading: null,
    // True when the cuisine is a guess from a meal word or an occasion rather than
    // something the user asked for. Only a guess may be dropped when it finds
    // nothing; a cuisine the user named is a requirement, not a hint.
    cuisineFromHint: false,
  };
  const occasion = intent.occasion ?? null;
  if (occasion && OCCASION_PLANS[occasion]) {
    const o = OCCASION_PLANS[occasion];
    if (!plan.cuisine && o.cuisine) { plan.cuisine = o.cuisine; plan.cuisineFromHint = true; }
    if (o.minPrice && !plan.minPrice) plan.minPrice = o.minPrice;
    if (o.maxEta && !plan.maxEta) plan.maxEta = o.maxEta;
    if (occasion === 'surprise') {
      // A fixed rotation rather than a random pick: the same ask gets the same
      // answer twice in a row, which makes it testable and not a slot machine.
      const seed = String(text ?? '').length + String(text ?? '').charCodeAt(0);
      if (!plan.cuisine) {
        plan.cuisine = SURPRISE_CUISINES[seed % SURPRISE_CUISINES.length];
        plan.cuisineFromHint = true;
      }
    }
    plan.occasion = occasion;
    plan.heading = `For ${o.label}`;
  }
  if (!plan.cuisine && plan.meal && MEAL_PLANS[plan.meal]) {
    plan.cuisine = MEAL_PLANS[plan.meal].cuisine;
    plan.cuisineFromHint = true;
  }
  if (!plan.heading && plan.meal && MEAL_PLANS[plan.meal]) plan.heading = `Some ${MEAL_PLANS[plan.meal].label} ideas`;
  return plan;
}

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
    diet: null, budget: null, budgetMin: null, maxEta: null, qty: null, cuisine: null, dishWord: null,
    meal: null, restaurantName: null, spicy: false, light: false, allergens: [], askedOpening: false,
  };
  for (const turn of history ?? []) {
    if (turn?.role === 'assistant') {
      if (/what are you in the mood for/i.test(String(turn.text ?? ''))) ctx.askedOpening = true;
      continue;
    }
    const earlier = parseIntent(turn?.text ?? '');
    if (earlier.dietStated) ctx.diet = earlier.diet;
    if (earlier.budget) ctx.budget = earlier.budget;
    if (earlier.budgetMin) ctx.budgetMin = earlier.budgetMin;
    if (earlier.meal) ctx.meal = earlier.meal;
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
    budgetMin: intent.budgetMin ?? prior.budgetMin ?? null,
    meal: intent.meal ?? prior.meal ?? null,
    maxEta: intent.maxEta ?? prior.maxEta ?? null,
    // A quantity carried over from an earlier turn is clamped the same way: an
    // out-of-range count must never reach the cart from context either.
    qty: intent.qtyStated ? intent.qty : Math.min(20, Math.max(1, Number(prior.qty ?? 1) || 1)),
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
    if (!updated.ok) return { reply: plainToolError(updated.error), calls };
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
  const offerOptions = async (heading, plan = {}) => {
    let browse = await run('search_restaurants', {
      cuisine: plan.cuisine ?? undefined,
      min_price: plan.minPrice ?? undefined,
      max_eta_minutes: plan.maxEta ?? undefined,
      diet,
      exclude_allergens: allergens,
      limit: 6,
    });
    // A cuisine hint or a price floor that finds nothing should not become a dead
    // end: drop the hint before dropping back to a question.
    if (!(browse.restaurants ?? []).length && (plan.maxEta || plan.cuisine || plan.minPrice)) {
      browse = await run('search_restaurants', { max_eta_minutes: plan.maxEta ?? undefined, diet, exclude_allergens: allergens, limit: 6 });
    }
    // A tight ETA can empty the list at breakfast time, when few kitchens are open.
    // Drop the ETA before dropping back to a question - but remember that the ETA is
    // what emptied it, so the reply can answer the constraint instead of ignoring it.
    let etaMissed = null;
    if (!(browse.restaurants ?? []).length && plan.maxEta) {
      const faster = await run('search_restaurants', { diet, exclude_allergens: allergens, limit: 6 });
      const times = (faster.restaurants ?? []).map((r) => Number(r.eta_minutes)).filter((n) => Number.isFinite(n));
      etaMissed = { asked: plan.maxEta, fastest: times.length ? Math.min(...times) : null };
      browse = faster;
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
    const inBudget = all.filter((r) => fitsBudget(r.cheapest_matching_dish, ctx.qty));
    const options = inBudget.length ? inBudget : all.slice(0, 3);
    if (!options.length) return null;
    if (etaMissed) {
      // Say the constraint cannot be met, with the number that proves it, and leave
      // the choice to the user instead of quietly dropping what they asked for.
      const fastest = etaMissed.fastest;
      const list = options.slice(0, 3).map((r) => `${r.name} (${r.cuisine}, ${r.eta_minutes} min, from ${rupees(r.cheapest_matching_dish)})`).join('; ');
      return {
        reply: `Nothing arrives in ${etaMissed.asked} minutes${fastest != null ? ` - the fastest is ${fastest} minutes` : ''}. These are the quickest that fit the rest of your request: ${list}. Want one of those, or a later delivery?`,
        calls,
        asked: true,
      };
    }
    const list = options.slice(0, 3).map((r) => `${r.name} (${r.cuisine}, from ${rupees(r.cheapest_matching_dish)}, ${r.eta_minutes} min)`).join('; ');
    // Phrasing that survives both shapes: with a lead like "Some dinner ideas" the
    // qualifiers have to read as one sentence, and with no lead they carry the
    // "places" themselves.
    const budgetBit = ctx.budget ? (heading ? ` under ${rupees(ctx.budget)}` : ` that come in under ${rupees(ctx.budget)}`) : '';
    const floorBit = plan.minPrice ? ` with dishes from ${rupees(plan.minPrice)}` : '';
    const etaBit = plan.maxEta ? (heading ? ` arriving in about ${plan.maxEta} minutes` : ` and arrive in about ${plan.maxEta} minutes`) : '';
    const lead = heading ?? `A few ${dietWord} places`;
    const caveat = inBudget.length || !ctx.budget ? '' : ` - none of those come in under ${rupees(ctx.budget)} all in though`;
    return {
      reply: `${lead}${floorBit}${budgetBit}${etaBit}: ${list}${caveat}. Which one?`,
      calls,
      asked: true,
    };
  };

  // A "yes" with nothing in the cart has nothing to confirm. Say that instead of
  // repeating the last search or asking a question it cannot answer.
  if (intent.yes && !hasItems && !ctx.cuisine && !ctx.dishWord && !ctx.restaurantName) {
    return { reply: 'There is nothing in the cart yet, so there is nothing to confirm. Tell me a dish or a cuisine and I will put it together.', calls, asked: true };
  }

  // 3. Work out what the message is really asking for. An occasion ("romantic
  //    date"), a meal word ("breakfast") and a price floor ("above 100") are all
  //    usable signals. None of them is the name of a restaurant.
  const plan = buildPlan(ctx, intent, text);
  const explicitSignal = Boolean(ctx.cuisine || ctx.dishWord || ctx.restaurantName);
  const hasConstraint = Boolean(
    ctx.budget || plan.minPrice || plan.maxEta || ctx.spicy || ctx.light || intent.dietStated,
  );

  // 4. A named restaurant is looked up first, and a miss becomes a search rather
  //    than a dead end. "I could not find a restaurant called X" is only true when
  //    the user named a restaurant; for "romantic date" the app was answering a
  //    question nobody asked.
  let search = null;
  if (ctx.restaurantName) {
    const named = ctx.restaurantName;
    search = await run('search_restaurants', { query: named, diet, exclude_allergens: allergens, limit: 6 });
    if (!(search.restaurants ?? []).length) {
      search = null;
      if (ctx.restaurantFromPhrase) {
        // The user said "order from X", so X really was meant to be a restaurant.
        // Say it is not on Twiggy and offer what is, rather than stopping there.
        const offered = await offerOptions(`${named} is not one of the ${profile.city} places on Twiggy - here are a few that should work`, plan);
        if (offered) return offered;
      }
      // A bare phrase that matches nothing is probably not a restaurant name at
      // all, so do not tell the user a restaurant is missing. Offer what is there
      // and ask which one - a question with real options in it, not a shrug.
      const offered = await offerOptions(`Nothing on Twiggy matches "${named}" - a few places that should work`, plan);
      if (offered) return offered;
      return {
        reply: `I am not sure what to look for there. Tell me a cuisine (biryani, Chinese, South Indian), a dish, or a budget?`,
        calls,
        asked: true,
      };
    }
  }

  if (!search) {
    // Nothing explicit to search on, but the message still says something usable -
    // an occasion, a meal, a budget, a spice level, a diet. Offer real options
    // instead of interrogating the user.
    if (!explicitSignal && (hasConstraint || plan.heading)) {
      const offered = await offerOptions(plan.heading ?? null, plan);
      if (offered) return offered;
    }

    if (!explicitSignal && !hasConstraint && !plan.heading) {
      // If the opening question has already been asked, asking it again is the loop
      // that made the app look broken. Offer something concrete instead.
      if (prior.askedOpening) {
        const offered = await offerOptions(`Still happy to sort it out - a few ${dietWord} places`, plan);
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

    // 5. Search on what the message actually said.
    search = await run('search_restaurants', {
      cuisine: plan.cuisine ?? undefined,
      min_price: plan.minPrice ?? undefined,
      max_price: ctx.budget ?? undefined,
      max_eta_minutes: plan.maxEta ?? undefined,
      diet,
      exclude_allergens: allergens,
    });

    // A cuisine guessed from a meal word or an occasion, or a price floor, is a
    // preference rather than a wall: if it finds nothing, search again without it
    // before telling the user nothing matches. A cuisine the user actually named is
    // never dropped - "chinese, and I am allergic to soy" must not quietly become
    // a dosa.
    if (!(search.restaurants ?? []).length && (plan.cuisineFromHint || plan.minPrice)) {
      search = await run('search_restaurants', {
        max_price: ctx.budget ?? undefined,
        max_eta_minutes: plan.maxEta ?? undefined,
        diet,
        exclude_allergens: allergens,
      });
    }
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
  let substitute = null;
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
      const best = [...candidates].sort((a, b) => b.rating - a.rating || a.price - b.price)[0];
      if (namedMissing && !substitute) {
        // This kitchen does not serve the dish the user named. Remember its best
        // safe dish, but keep looking for one that does serve it before offering
        // a substitute - "biriyani" should not become a vada while a biryani
        // kitchen is two doors down.
        substitute = { restaurant, dish: best, namedMissing };
        continue;
      }
      chosen = { restaurant, dish: best, namedMissing };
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

  // No restaurant serves the dish the user named. Offer the best safe substitute
  // from the first place that had anything, rather than an empty answer.
  if (!chosen && substitute) chosen = substitute;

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
  if (!added.ok) return { reply: plainToolError(added.error), calls };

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
