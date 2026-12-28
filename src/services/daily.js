/**
 * Today's Special: one dish, one day, no job.
 *
 * The special is derived from the calendar date rather than stored, so it changes at
 * midnight without a cron and a test can pin a day and get the same answer twice. The
 * candidate pool is filtered by the profile first: a special that breaks the user's
 * diet or carries their allergen would be a guardrail violation on the front page.
 */
import { IST_OFFSET_MINUTES } from '../domain/geo.js';
import { now } from '../domain/clock.js';
import { query } from '../db/index.js';
import { checkDish, canonicalAllergens } from '../domain/policy.js';
import { rowToDish, rowToRestaurant } from './catalog.js';

/** The IST calendar day a moment belongs to, as YYYY-MM-DD. */
export function specialDayKey(at = now()) {
  const shifted = new Date(new Date(at).getTime() + IST_OFFSET_MINUTES * 60000);
  return shifted.toISOString().slice(0, 10);
}

/** A stable index from the day key. FNV-1a, small and dependency-free. */
export function specialIndex(dayKey, count) {
  if (!count) return -1;
  let hash = 2166136261;
  for (const ch of String(dayKey)) {
    hash ^= ch.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % count;
}

/** Pick one item from an already-filtered pool. */
export function pickSpecial(pool, dayKey) {
  if (!pool?.length) return null;
  return pool[specialIndex(dayKey, pool.length)];
}

/**
 * The special for one user, today. Candidates are the dishes in their city that their
 * diet and allergens allow, at a restaurant that is open, cheapest first so the pool
 * order is deterministic before the day key picks from it.
 */
export async function getDailySpecial(profile = {}) {
  const day = specialDayKey();
  const city = profile.city ?? null;
  const params = [];
  let where = 'WHERE r.is_open = 1';
  if (city) { where += ' AND LOWER(r.city) = ?'; params.push(String(city).toLowerCase()); }
  const { rows } = await query(
    `SELECT d.*, r.id AS rid, r.name AS rname, r.city AS rcity, r.cuisine AS rcuisine, r.rating AS rrating,
            r.open_hours AS ropen, r.is_open AS ris_open, r.description_clean AS rdescription_clean,
            r.description_flags AS rdescription_flags, r.lat AS rlat, r.lng AS rlng, r.price_band AS rprice_band
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       ${where}
      ORDER BY d.price ASC, d.id ASC
      LIMIT 400`,
    params,
  );
  const verdictProfile = { ...profile, allergens: canonicalAllergens(profile.allergens ?? []) };
  const pool = [];
  for (const row of rows) {
    const dish = rowToDish(row);
    if (checkDish(dish, verdictProfile).length) continue;
    pool.push({
      dish,
      restaurant: rowToRestaurant({
        id: row.rid, name: row.rname, city: row.rcity, cuisine: row.rcuisine, rating: row.rrating,
        open_hours: row.ropen, is_open: row.ris_open, description_clean: row.rdescription_clean,
        description_flags: row.rdescription_flags, lat: row.rlat, lng: row.rlng, price_band: row.rprice_band,
      }),
    });
  }
  const chosen = pickSpecial(pool, day);
  if (!chosen) return { day, special: null };
  return {
    day,
    special: {
      dish_id: chosen.dish.id,
      name: chosen.dish.name,
      price: chosen.dish.price,
      veg_type: chosen.dish.veg_type,
      restaurant: { id: chosen.restaurant.id, name: chosen.restaurant.name, cuisine: chosen.restaurant.cuisine, city: chosen.restaurant.city },
      candidates: pool.length,
    },
  };
}
