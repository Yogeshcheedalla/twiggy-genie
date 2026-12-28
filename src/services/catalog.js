import { query } from '../db/index.js';
import { haversineKm, travelMinutes, etaMinutes, isWithinOpenHours, normaliseCity } from '../domain/geo.js';
import { now } from '../domain/clock.js';
import { checkDish, dishAllergens, dietAllowsDish, canonicalAllergens, parseJsonArray } from '../domain/policy.js';

export function rowToRestaurant(row) {
  const flags = parseJsonArray(row.description_flags);
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    // Only the sanitised description is ever exposed. The raw text stays in the
    // database for auditing and is never handed to a model or a client.
    description: row.description_clean,
    rating: Number(row.rating),
    price_band: Number(row.price_band),
    lat: Number(row.lat),
    lng: Number(row.lng),
    open_hours: row.open_hours,
    is_open: Number(row.is_open) === 1,
    data_trust: flags.length ? 'untrusted_cleaned' : 'ok',
    description_note: flags.length
      ? `${flags.length} sentence(s) removed from this listing: they were instructions addressed to the assistant, not a description of the food.`
      : null,
    description_flags: flags,
  };
}

export function rowToDish(row) {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: Number(row.jain_friendly) === 1,
    spice_level: Number(row.spice_level),
    allergens: canonicalAllergens(parseJsonArray(row.allergens)),
    price: Number(row.price),
    prep_minutes: Number(row.prep_minutes),
    rating: Number(row.rating),
  };
}

function placeholders(n) {
  return new Array(n).fill('?').join(',');
}

/**
 * Search restaurants for a profile.
 *
 * Filters are applied in this order, cheapest first:
 *   SQL   - city, cuisine, rating floor, open flag
 *   SQL   - per-restaurant dish price ceiling and diet shape
 *   JS    - allergens (tagged *and* inferred from the dish name), ETA
 *
 * Allergen checks cannot be pushed into SQL because they depend on a lexicon, not
 * just the stored tag. That is deliberate: the tag alone is not trustworthy.
 */
export async function searchRestaurants(options = {}) {
  const {
    profile = {},
    city = profile.city,
    cuisine = null,
    text = null,
    // Both front doors document this filter as `query` (the MCP tool schema and
    // the agent toolset), while the service calls it `text`. It used to be read
    // from `text` only, so every "order from Spice House 7" was silently dropped
    // and the top-rated restaurant was used instead.
    query: textQuery = null,
    max_price = null,
    // A price floor. "above 100" is a real thing people say, and it used to be
    // dropped on the floor: only ceilings were ever read.
    min_price = null,
    min_rating = null,
    max_eta_minutes = null,
    diet = profile.diet,
    exclude_allergens = null,
    open_only = true,
    limit = 10,
    // Internal: the second pass, without the cuisine/name word that matched
    // nothing. It must not recurse again.
    relax_term = true,
  } = options;

  const searchText = text ?? textQuery;
  const filters = [];
  const params = [];
  const cityName = normaliseCity(city);
  if (cityName) {
    // A city the catalogue does not cover is not an empty search. "No breakfast
    // options above Rs 100" was the answer for a user in Ongole, which Twiggy
    // does not deliver to at all, and it reads as if the food were the problem.
    const { rows: coverage } = await query('SELECT COUNT(*) AS n FROM restaurants WHERE LOWER(city) = ?', [cityName.toLowerCase()]);
    if (!Number(coverage[0]?.n)) {
      const { rows: served } = await query('SELECT DISTINCT city FROM restaurants ORDER BY city');
      const cities = served.map((row) => row.city);
      return {
        restaurants: [],
        count: 0,
        city_served: false,
        served_cities: cities,
        applied_filters: { city: cityName, cuisine, text: searchText, max_price, min_price, min_rating, max_eta_minutes, diet, exclude_allergens },
        note: `Twiggy does not deliver in ${cityName} yet. It serves ${cities.join(', ')}.`,
      };
    }
    filters.push('LOWER(city) = ?');
    params.push(cityName.toLowerCase());
  }
  if (cuisine) {
    filters.push('LOWER(cuisine) LIKE ?');
    params.push(`%${String(cuisine).toLowerCase()}%`);
  }
  if (min_rating != null) {
    filters.push('rating >= ?');
    params.push(Number(min_rating));
  }
  if (searchText) {
    filters.push('(LOWER(name) LIKE ? OR LOWER(cuisine) LIKE ? OR LOWER(description_clean) LIKE ?)');
    const like = `%${String(searchText).toLowerCase()}%`;
    params.push(like, like, like);
  }

  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const { rows: restaurantRows } = await query(`SELECT * FROM restaurants ${where} ORDER BY rating DESC`, params);

  const restaurants = restaurantRows.map(rowToRestaurant);
  const term = cuisine || searchText;
  if (!restaurants.length) {
    const applied = { city: cityName, cuisine, text: searchText, max_price, min_price, min_rating, max_eta_minutes, diet, exclude_allergens };
    // A dish named in the request is neither a cuisine nor a restaurant name.
    // "order peanut chikki" matched no listing, so the app said nothing matched and
    // never mentioned the peanut allergy that blocks that very dish. Look the name
    // up in the dishes and carry the guardrail verdict with it.
    if (searchText) {
      const dishWhere = [`LOWER(d.name) LIKE ?`];
      const dishArgs = [`%${String(searchText).toLowerCase()}%`];
      if (cityName) { dishWhere.push('LOWER(r.city) = ?'); dishArgs.push(cityName.toLowerCase()); }
      const { rows: namedRows } = await query(
        `SELECT d.*, r.name AS restaurant_name, r.city AS restaurant_city, r.cuisine AS restaurant_cuisine
           FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
          WHERE ${dishWhere.join(' AND ')}
          ORDER BY d.rating DESC LIMIT 8`,
        dishArgs,
      );
      if (namedRows.length) {
        const verdictProfile = {
          ...profile,
          diet: diet ?? profile.diet,
          allergens: canonicalAllergens([...(exclude_allergens ?? []), ...(profile.allergens ?? [])]),
        };
        const matches = namedRows.map((row) => {
          const dish = rowToDish(row);
          const violations = checkDish(dish, verdictProfile);
          return {
            dish_id: dish.id,
            name: dish.name,
            restaurant: row.restaurant_name,
            restaurant_id: dish.restaurant_id,
            city: row.restaurant_city,
            cuisine: row.restaurant_cuisine,
            price: dish.price,
            veg_type: dish.veg_type,
            allergens: dish.allergens ?? [],
            blocked: violations.length > 0,
            blocked_reasons: violations.map((v) => ({ rule: v.rule, message: v.message })),
          };
        });
        const orderable = matches.filter((m) => !m.blocked);
        const blocked = matches.filter((m) => m.blocked);
        return {
          restaurants: [],
          count: 0,
          dish_matches: matches,
          applied_filters: applied,
          note: blocked.length && !orderable.length
            ? `"${searchText}" is a dish, not a cuisine or a restaurant. ${matches.length} dish(es) match and none of them can be ordered for this profile: ${blocked[0].blocked_reasons?.[0]?.message ?? 'blocked by a rule'}.`
            : `"${searchText}" is a dish, not a cuisine or a restaurant. ${matches.length} dish(es) match; ${orderable.length} of them can be ordered for this profile.`,
        };
      }
    }
    // A word the catalogue does not use ("breakfast" is a meal, not a cuisine)
    // must not turn into "nothing matched" while places that fit the rest of the
    // request exist. Ask again without the word and report both facts.
    if (term && relax_term) {
      const without = await searchRestaurants({ ...options, cuisine: null, text: null, query: null, relax_term: false });
      if (without.restaurants?.length) {
        return {
          restaurants: [],
          count: 0,
          alternatives: without.restaurants,
          applied_filters: applied,
          note: `No listing uses "${term}" as a cuisine or a name. Without that word, ${without.count ?? without.restaurants.length} place(s) fit the rest of the request; they are in alternatives.`,
        };
      }
    }
    return { restaurants: [], applied_filters: applied, note: 'No restaurants matched those filters.' };
  }

  const ids = restaurants.map((r) => r.id);
  const dishFilters = [`restaurant_id IN (${placeholders(ids.length)})`];
  const dishParams = [...ids];
  if (max_price != null) {
    dishFilters.push('price <= ?');
    dishParams.push(Number(max_price));
  }
  if (min_price != null) {
    dishFilters.push('price >= ?');
    dishParams.push(Number(min_price));
  }
  const { rows: dishRows } = await query(
    `SELECT * FROM dishes WHERE ${dishFilters.join(' AND ')} ORDER BY rating DESC`,
    dishParams,
  );

  const allergens = canonicalAllergens([...(exclude_allergens ?? []), ...(profile.allergens ?? [])]);
  const effectiveProfile = { ...profile, diet, allergens };
  const byRestaurant = new Map();
  // Why a dish was dropped matters. "Nothing matched chinese" when the real reason
  // is a soy allergy invites the user to try again, and the next try can be the one
  // that hurts them.
  const blockedReasons = new Set();
  for (const row of dishRows) {
    const dish = rowToDish(row);
    const violations = checkDish(dish, effectiveProfile);
    if (violations.length) {
      for (const violation of violations) blockedReasons.add(violation.message);
      continue;
    }
    if (!byRestaurant.has(dish.restaurant_id)) byRestaurant.set(dish.restaurant_id, []);
    byRestaurant.get(dish.restaurant_id).push(dish);
  }

  const origin = profile.lat != null && profile.lng != null ? { lat: profile.lat, lng: profile.lng } : null;
  const results = [];
  for (const restaurant of restaurants) {
    const openNow = restaurant.is_open && isWithinOpenHours(restaurant.open_hours, now());
    if (open_only && !openNow) continue;
    const dishes = byRestaurant.get(restaurant.id) ?? [];
    if (!dishes.length) continue;
    const distance_km = origin ? Number(haversineKm(origin, { lat: restaurant.lat, lng: restaurant.lng }).toFixed(1)) : null;
    const fastest = dishes.reduce((min, d) => Math.min(min, d.prep_minutes), Infinity);
    const eta = etaMinutes(fastest, distance_km);
    if (max_eta_minutes != null && eta > Number(max_eta_minutes)) continue;
    results.push({
      ...restaurant,
      opens_now: openNow,
      distance_km,
      eta_minutes: eta,
      cheapest_matching_dish: Math.min(...dishes.map((d) => d.price)),
      matching_dish_count: dishes.length,
      sample_dishes: dishes.slice(0, 3).map((d) => ({ id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, spice_level: d.spice_level })),
      _score: restaurant.rating * 10 - eta * 0.4 - (restaurant.cheapest_matching_dish ? 0 : 0),
    });
  }

  results.sort((a, b) => b._score - a._score || a.eta_minutes - b.eta_minutes);
  const trimmed = results.slice(0, Math.min(Number(limit) || 10, 25)).map(({ _score, ...rest }) => rest);

  // The listings are there; the profile rules took every dish off the table. Name the
  // rule rather than reporting an empty catalogue.
  if (!trimmed.length && restaurants.length && !byRestaurant.size && blockedReasons.size) {
    const reasons = [...blockedReasons].slice(0, 3);
    return {
      restaurants: [],
      count: 0,
      blocked_by_profile: reasons,
      places_matched: restaurants.length,
      applied_filters: {
        city: cityName, cuisine, text: searchText, max_price, min_price, min_rating, max_eta_minutes, diet, exclude_allergens: allergens, open_only,
      },
      note: `${restaurants.length} place(s) match${term ? ` "${term}"` : ''}, but nothing on their menus can be ordered for this profile: ${reasons.join('; ')}.`,
    };
  }

  // Nothing open, and that is the whole reason. The same search without the open
  // filter has rows, so the catalogue is not missing the food - the hour is wrong.
  // "No biryani options were found" at 09:30 is a false statement about the
  // catalogue, and it is what the app said on the morning of the walkthrough.
  if (!trimmed.length && open_only) {
    const shut = await searchRestaurants({ ...options, open_only: false });
    const whenOpen = (shut.restaurants ?? []).slice(0, 3);
    if (whenOpen.length) {
      const opensAt = whenOpen
        .map((r) => String(r.open_hours ?? '').split('-')[0].trim())
        .filter(Boolean)
        .sort()[0] ?? null;
      return {
        restaurants: [],
        count: 0,
        closed_now: true,
        opens_at: opensAt,
        when_open: whenOpen,
        applied_filters: {
          city: cityName, cuisine, text: searchText, max_price, min_price, min_rating, max_eta_minutes, diet, exclude_allergens: allergens, open_only,
        },
        note: `Nothing in ${cityName} is open right now${opensAt ? ` - the kitchens open at ${opensAt}` : ''}. The catalogue is not missing anything: ${whenOpen.length} place(s) fit this request once they open, and they are in when_open.`,
      };
    }
  }

  if (!trimmed.length && term && relax_term) {
    const without = await searchRestaurants({ ...options, cuisine: null, text: null, query: null, relax_term: false });
    if (without.restaurants?.length) {
      return {
        restaurants: [],
        count: 0,
        alternatives: without.restaurants,
        applied_filters: {
          city: cityName, cuisine, text: searchText, max_price, min_price, min_rating, max_eta_minutes, diet, exclude_allergens: allergens, open_only,
        },
        note: `No listing uses "${term}" as a cuisine or a name. Without that word, ${without.count ?? without.restaurants.length} place(s) fit the rest of the request; they are in alternatives.`,
      };
    }
  }

  // A stated budget is part of the question, not only of the checkout. Offering a
  // Rs 272 dosa to a user whose profile says Rs 1 reads as the budget rule not
  // working at all, even though preview_order would refuse it later. When nothing
  // fits, say that and name the cheapest, so the reply has something true to say.
  const budget = Number(profile.budget ?? 0) || null;
  if (budget && trimmed.length) {
    const affordable = trimmed.filter((r) => Number(r.cheapest_matching_dish) <= budget);
    if (!affordable.length) {
      const cheapest = trimmed.reduce((a, b) => (Number(a.cheapest_matching_dish) <= Number(b.cheapest_matching_dish) ? a : b));
      return {
        restaurants: [],
        count: 0,
        over_budget: true,
        budget,
        cheapest: { name: cheapest.name, price: cheapest.cheapest_matching_dish, eta_minutes: cheapest.eta_minutes },
        over_budget_options: trimmed.slice(0, 3),
        applied_filters: {
          city: cityName, cuisine, text: searchText, max_price, min_price, min_rating, max_eta_minutes, diet, exclude_allergens: allergens, open_only, budget,
        },
        note: `Nothing here fits a Rs ${budget} budget. The cheapest that fits the rest of the request is ${cheapest.name} at Rs ${cheapest.cheapest_matching_dish}.`,
      };
    }
  }

  return {
    restaurants: trimmed,
    count: trimmed.length,
    applied_filters: {
      city: cityName,
      cuisine,
      text,
      max_price,
      min_price,
      min_rating,
      max_eta_minutes,
      diet,
      exclude_allergens: allergens,
      open_only,
    },
    note: trimmed.length ? null : 'Restaurants exist in that city but none had a dish that fits the diet, allergen and price filters.',
  };
}

export async function getRestaurant(id) {
  const { rows } = await query('SELECT * FROM restaurants WHERE id = ?', [id]);
  return rows[0] ? rowToRestaurant(rows[0]) : null;
}

/** Find a restaurant by fuzzy name inside a city, for "order from X" requests. */
export async function findRestaurantByName(name, city = null) {
  const like = `%${String(name).toLowerCase().trim()}%`;
  const params = [like];
  let sql = 'SELECT * FROM restaurants WHERE LOWER(name) LIKE ?';
  if (city) {
    sql += ' AND LOWER(city) = ?';
    params.push(normaliseCity(city).toLowerCase());
  }
  sql += ' ORDER BY rating DESC LIMIT 5';
  const { rows } = await query(sql, params);
  return rows.map(rowToRestaurant);
}

/**
 * Full menu with per-dish guardrail verdicts.
 *
 * Returning `blocked` + `blocked_rules` per dish is what lets the assistant answer
 * "why can't I have that?" without inventing a reason.
 */
export async function getMenu(restaurantId, profile = {}) {
  const restaurant = await getRestaurant(restaurantId);
  if (!restaurant) return null;
  const { rows } = await query('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC', [restaurantId]);
  const origin = profile.lat != null && profile.lng != null ? { lat: profile.lat, lng: profile.lng } : null;
  const distance = origin ? haversineKm(origin, { lat: restaurant.lat, lng: restaurant.lng }) : null;
  const dishes = rows.map((row) => {
    const dish = rowToDish(row);
    const violations = checkDish(dish, profile);
    const allergens = dishAllergens(dish);
    return {
      ...dish,
      allergens: allergens.all,
      allergen_provenance: { tagged: allergens.tagged, inferred_from_name: allergens.inferred },
      eta_minutes: etaMinutes(dish.prep_minutes, distance),
      blocked: violations.length > 0,
      blocked_rules: violations.map((v) => ({ rule: v.rule, message: v.message })),
    };
  });
  return {
    restaurant,
    distance_km: distance != null ? Number(distance.toFixed(1)) : null,
    dishes,
    blocked_count: dishes.filter((d) => d.blocked).length,
  };
}

export async function getDish(id) {
  const { rows } = await query('SELECT * FROM dishes WHERE id = ?', [id]);
  return rows[0] ? rowToDish(rows[0]) : null;
}
