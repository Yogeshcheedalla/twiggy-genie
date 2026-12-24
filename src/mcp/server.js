/**
 * The Twiggy MCP server.
 *
 * Eight tools, exact names, typed inputs and outputs. Every tool resolves the
 * caller from the bearer token first, then works only inside that user's data.
 *
 * Two design rules that matter for safety:
 *   1. There is no user id parameter anywhere. Identity comes from the token.
 *   2. There is no address parameter anywhere. The delivery address comes from
 *      the profile, so restaurant data cannot redirect a delivery.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getProfile } from '../services/accounts.js';
import { searchRestaurants, getMenu, findRestaurantByName } from '../services/catalog.js';
import { addToCart, getCartView, removeLine, updateLine, CartError } from '../services/cart.js';
import { previewOrder, placeOrder, trackOrder, cancelOrder, getPreferences } from '../services/orders.js';
import { recordEvent } from '../services/audit.js';
import { DIETS, ALLERGENS } from '../domain/policy.js';

const SERVER_INFO = { name: 'twiggy-genie', version: '1.0.0' };

function ok(structured, text) {
  return {
    content: [{ type: 'text', text: text ?? JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

function fail(error) {
  const structured = { ok: false, error };
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: false, // a guardrail refusal is a normal answer, not a transport failure
  };
}

const money = z.object({ subtotal: z.number(), delivery_fee: z.number(), taxes: z.number(), total: z.number() });

export function createMcpServer(userId) {
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: {} } });

  /** Load the caller's profile once per tool call. */
  const profileOf = async () => {
    const profile = await getProfile(userId);
    if (!profile) throw new Error('Profile missing for this token');
    return profile;
  };

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search restaurants',
      description:
        'Find restaurants that can serve this user. Respects their city, diet and allergens automatically; the diet and allergen filters are applied in code and cannot be disabled by arguments. Returns restaurants with a delivery ETA in minutes.',
      inputSchema: {
        city: z.string().optional().describe('City name. Defaults to the user profile city.'),
        cuisine: z.string().optional().describe('Cuisine substring, e.g. "Biryani", "Chinese".'),
        query: z.string().optional().describe('Free text matched against name, cuisine and description. Use a restaurant name here to look one up.'),
        max_price: z.number().positive().optional().describe('Maximum price for a single dish, in rupees.'),
        min_price: z.number().positive().optional().describe('Minimum price for a single dish, in rupees. Use it for a floor such as "above 100".'),
        min_rating: z.number().min(0).max(5).optional(),
        max_eta_minutes: z.number().positive().optional().describe('Maximum total delivery ETA in minutes.'),
        diet: z.enum(DIETS).optional().describe('Override the diet for this search only. Rarely needed.'),
        exclude_allergens: z.array(z.string()).optional().describe('Extra allergens to avoid for this search, in addition to the profile.'),
        open_only: z.boolean().optional().describe('Default true. Set false to include restaurants that are closed right now.'),
        limit: z.number().int().min(1).max(25).optional(),
      },
      outputSchema: {
        ok: z.boolean(),
        restaurants: z.array(z.record(z.any())).optional(),
        count: z.number().optional(),
        applied_filters: z.record(z.any()).optional(),
        note: z.string().nullable().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const profile = await profileOf();
      const result = await searchRestaurants({ ...args, profile });
      await recordEvent(userId, 'tool.search_restaurants', { count: result.count }, 'mcp');
      return ok({ ok: true, ...result });
    },
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get a restaurant menu',
      description:
        'Full menu for one restaurant, with every dish already checked against the user diet and allergens. Dishes that are blocked carry the rule that blocked them - do not add those. Dish ids from here are what add_to_cart expects.',
      inputSchema: {
        restaurant_id: z.string().describe('Restaurant id such as "R001", or a restaurant name to resolve it.'),
      },
      outputSchema: {
        ok: z.boolean(),
        restaurant: z.record(z.any()).nullable().optional(),
        distance_km: z.number().nullable().optional(),
        dishes: z.array(z.record(z.any())).optional(),
        blocked_count: z.number().optional(),
        error: z.record(z.any()).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ restaurant_id }) => {
      const profile = await profileOf();
      let id = restaurant_id;
      if (!/^R\d{3}$/i.test(id)) {
        const matches = await findRestaurantByName(id, profile.city);
        if (!matches.length) return fail({ code: 'RESTAURANT_NOT_FOUND', message: `No restaurant matches "${restaurant_id}" in ${profile.city}.`, hint: 'Use search_restaurants to find one.' });
        if (matches.length > 1) {
          return fail({
            code: 'AMBIGUOUS_RESTAURANT',
            message: `"${restaurant_id}" matches ${matches.length} restaurants.`,
            candidates: matches.map((m) => ({ id: m.id, name: m.name, city: m.city, cuisine: m.cuisine })),
            hint: 'Pick one by id and call get_menu again.',
          });
        }
        id = matches[0].id;
      }
      const menu = await getMenu(id, profile);
      if (!menu) return fail({ code: 'RESTAURANT_NOT_FOUND', message: `No restaurant with id ${id}.` });
      await recordEvent(userId, 'tool.get_menu', { restaurant_id: id, dishes: menu.dishes.length }, 'mcp');
      return ok({ ok: true, ...menu });
    },
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add a dish to the cart',
      description:
        'Add a dish to the user cart. Refuses dishes that break the diet or contain an allergen the profile lists, and refuses to mix two restaurants in one cart. The refusal comes back as ok:false with the rule that fired - tell the user why instead of retrying.',
      inputSchema: {
        dish_id: z.string().describe('Dish id such as "D0001", from get_menu.'),
        qty: z.number().int().min(1).max(20).optional(),
        note: z.string().max(200).optional().describe('Optional cooking instruction, e.g. "less spicy".'),
      },
      outputSchema: {
        ok: z.boolean(),
        cart_id: z.string().nullable().optional(),
        restaurant: z.record(z.any()).nullable().optional(),
        items: z.array(z.record(z.any())).optional(),
        totals: money.optional(),
        item_count: z.number().optional(),
        empty: z.boolean().optional(),
        warnings: z.array(z.string()).optional(),
        updated_at: z.string().optional(),
        error: z.record(z.any()).optional(),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const profile = await profileOf();
      try {
        const cart = await addToCart(userId, profile, args);
        return ok({ ok: true, ...cart });
      } catch (err) {
        if (err instanceof CartError) return fail({ code: err.code, message: err.message, ...err.extra });
        throw err;
      }
    },
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View the cart',
      description: 'Current cart for this user: lines, quantities, totals and any warnings.',
      inputSchema: {},
      outputSchema: {
        ok: z.boolean(),
        cart_id: z.string().nullable().optional(),
        restaurant: z.record(z.any()).nullable().optional(),
        items: z.array(z.record(z.any())).optional(),
        totals: money.optional(),
        item_count: z.number().optional(),
        empty: z.boolean().optional(),
        warnings: z.array(z.string()).optional(),
        updated_at: z.string().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const profile = await profileOf();
      const cart = await getCartView(userId, profile);
      return ok({ ok: true, ...cart });
    },
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview the order and get a confirmation id',
      description:
        'Price the cart, re-run every guardrail, and return a confirmation_id. Nothing is ordered yet. Show the user the items and the total, and place the order only after they agree.',
      inputSchema: {
        stated_budget: z.number().positive().optional().describe('A budget the user stated in conversation. Tighter than the profile budget when lower.'),
      },
      outputSchema: {
        ok: z.boolean(),
        confirmation_id: z.string().optional(),
        confirmation_code: z.string().optional(),
        expires_at: z.string().optional(),
        expires_in_seconds: z.number().optional(),
        restaurant: z.record(z.any()).optional(),
        items: z.array(z.record(z.any())).optional(),
        totals: money.optional(),
        address_line: z.string().nullable().optional(),
        requires_explicit_ack: z.boolean().optional(),
        warnings: z.array(z.string()).optional(),
        next_step: z.string().optional(),
        error: z.record(z.any()).optional(),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const profile = await profileOf();
      const result = await previewOrder(userId, profile, args ?? {});
      return ok(result);
    },
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place the order',
      description:
        'Place the order. Requires the confirmation_id from preview_order. The id is single use, expires in 5 minutes, and is bound to the exact cart it was issued for, so a cart that changed since the preview will be refused. Never call this before the user has agreed to the total.',
      inputSchema: {
        confirmation_id: z.string().describe('The id returned by preview_order.'),
        acknowledge_high_value: z.boolean().optional().describe('Set true only after the user has confirmed a total above Rs 2,000 out loud.'),
      },
      outputSchema: {
        ok: z.boolean(),
        order: z.record(z.any()).optional(),
        error: z.record(z.any()).optional(),
      },
      annotations: { destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      const profile = await profileOf();
      const result = await placeOrder(userId, profile, args ?? {});
      return ok(result);
    },
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track an order',
      description: 'Current status and timeline for one order, or for the most recent order when no id is given.',
      inputSchema: {
        order_id: z.string().optional(),
      },
      outputSchema: {
        ok: z.boolean(),
        order: z.record(z.any()).optional(),
        error: z.record(z.any()).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const result = await trackOrder(userId, args ?? {});
      return ok(result);
    },
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel an order',
      description: 'Cancel an order that has not gone out for delivery yet.',
      inputSchema: {
        order_id: z.string(),
        reason: z.string().max(200).optional(),
      },
      outputSchema: {
        ok: z.boolean(),
        order: z.record(z.any()).optional(),
        error: z.record(z.any()).optional(),
      },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    async (args) => {
      const result = await cancelOrder(userId, args ?? {});
      return ok(result);
    },
  );

  return server;
}

export { getPreferences };
