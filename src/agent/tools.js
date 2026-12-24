/**
 * The agent's tool surface.
 *
 * The MCP server (src/mcp/server.js) is the public contract. This module is the
 * in-process equivalent the Genie web agent uses, calling the same service
 * functions - so the guardrails cannot differ between the two front doors.
 */
import { searchRestaurants, getMenu, findRestaurantByName } from '../services/catalog.js';
import { addToCart, getCartView, updateLine, clearCart, CartError } from '../services/cart.js';
import { previewOrder, placeOrder, trackOrder, cancelOrder } from '../services/orders.js';

const S = (props = {}, required = []) => ({ type: 'object', properties: props, required, additionalProperties: false });

export const TOOL_SPECS = [
  {
    name: 'search_restaurants',
    description: 'Find restaurants that can serve this user. Diet and allergens are applied automatically.',
    parameters: S({
      city: { type: 'string' },
      cuisine: { type: 'string' },
      query: { type: 'string' },
      max_price: { type: 'number' },
      min_price: { type: 'number' },
      min_rating: { type: 'number' },
      max_eta_minutes: { type: 'number' },
      limit: { type: 'number' },
    }),
  },
  {
    name: 'get_menu',
    description: 'Full menu for one restaurant with each dish already checked against the diet and allergens.',
    parameters: S({ restaurant_id: { type: 'string' } }, ['restaurant_id']),
  },
  {
    name: 'add_to_cart',
    description: 'Add a dish to the cart. Refuses dishes that break the diet or contain a listed allergen.',
    parameters: S({ dish_id: { type: 'string' }, qty: { type: 'number' }, note: { type: 'string' } }, ['dish_id']),
  },
  { name: 'view_cart', description: 'Current cart with totals and warnings.', parameters: S({}) },
  {
    name: 'preview_order',
    description: 'Price the cart and get a confirmation id. Nothing is ordered yet.',
    parameters: S({ stated_budget: { type: 'number' } }),
  },
  {
    name: 'place_order',
    description: 'Place the order using the confirmation id from preview_order. Only after the user agrees.',
    parameters: S({ confirmation_id: { type: 'string' }, acknowledge_high_value: { type: 'boolean' } }, ['confirmation_id']),
  },
  { name: 'track_order', description: 'Status and timeline of an order.', parameters: S({ order_id: { type: 'string' } }) },
  { name: 'cancel_order', description: 'Cancel an order before it goes out for delivery.', parameters: S({ order_id: { type: 'string' }, reason: { type: 'string' } }, ['order_id']) },
];

export function createToolset(userId, profile) {
  const call = async (name, args = {}) => {
    switch (name) {
      case 'search_restaurants':
        return searchRestaurants({ ...args, profile });
      case 'get_menu': {
        let id = args.restaurant_id;
        if (!/^R\d{3}$/i.test(String(id))) {
          const matches = await findRestaurantByName(String(id), profile.city);
          if (!matches.length) return { ok: false, error: { code: 'RESTAURANT_NOT_FOUND', message: `No restaurant matches "${id}".` } };
          if (matches.length > 1) return { ok: false, error: { code: 'AMBIGUOUS_RESTAURANT', message: `"${id}" matches several restaurants.`, candidates: matches } };
          id = matches[0].id;
        }
        const menu = await getMenu(id, profile);
        return menu ? { ok: true, ...menu } : { ok: false, error: { code: 'RESTAURANT_NOT_FOUND', message: `No restaurant ${id}.` } };
      }
      case 'add_to_cart':
        try {
          return { ok: true, ...(await addToCart(userId, profile, args)) };
        } catch (err) {
          if (err instanceof CartError) return { ok: false, error: { code: err.code, message: err.message, ...err.extra } };
          throw err;
        }
      case 'view_cart':
        return { ok: true, ...(await getCartView(userId, profile)) };
      case 'preview_order':
        return previewOrder(userId, profile, args);
      case 'place_order':
        return placeOrder(userId, profile, args);
      case 'track_order':
        return trackOrder(userId, args);
      case 'cancel_order':
        return cancelOrder(userId, args);
      case 'update_qty':
        return { ok: true, ...(await updateLine(userId, profile, args)) };
      case 'clear_cart':
        return { ok: true, ...(await clearCart(userId, profile)) };
      default:
        return { ok: false, error: { code: 'UNKNOWN_TOOL', message: `No tool ${name}` } };
    }
  };
  return { specs: TOOL_SPECS, call };
}
