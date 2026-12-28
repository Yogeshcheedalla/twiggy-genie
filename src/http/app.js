import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { query, one } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { DIETS } from '../domain/policy.js';
import { normaliseCity } from '../domain/geo.js';
import { createUser, findUserByEmail, verifyPassword, getProfile, updateProfile, issueToken, resolveToken, bearerFrom, revokeToken, maybePruneEvalUsers } from '../services/accounts.js';
import { searchRestaurants, getMenu } from '../services/catalog.js';
import { getDailySpecial } from '../services/daily.js';
import { addToCart, getCartView, updateLine, removeLine, clearCart, CartError } from '../services/cart.js';
import { previewOrder, placeOrder, trackOrder, cancelOrder, listOrders, getPreferences } from '../services/orders.js';
import { countViolations } from '../services/audit.js';
import { createMcpServer } from '../mcp/server.js';
import { runAgent } from '../agent/loop.js';
import { statedDiet } from '../agent/stub.js';
import { providerName, modelName, providerStatus } from '../agent/providers.js';

const SESSION_COOKIE = 'tg_sid';
const isProd = process.env.NODE_ENV === 'production';

function fail(res, status, code, message, extra = {}) {
  return res.status(status).json({ ok: false, error: { code, message, ...extra } });
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  /* ---------------------------------------------------------------- auth ---- */

  const userFrom = async (req) => {
    const bearer = bearerFrom(req.headers.authorization);
    if (bearer) {
      const resolved = await resolveToken(bearer);
      if (resolved) return { user_id: resolved.user_id, via: 'bearer' };
      return null;
    }
    const cookie = req.cookies?.[SESSION_COOKIE] ?? parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!cookie) return null;
    const resolved = await resolveToken(cookie);
    return resolved ? { user_id: resolved.user_id, via: 'cookie' } : null;
  };

  const requireUser = async (req, res, next) => {
    const user = await userFrom(req);
    if (!user) return fail(res, 401, 'UNAUTHORIZED', 'Sign in, or send a bearer token.');
    req.user = user;
    req.profile = await getProfile(user.user_id);
    if (!req.profile) return fail(res, 401, 'PROFILE_MISSING', 'No profile for this account.');
    next();
  };

  /* --------------------------------------------------------------- health --- */

  app.get('/healthz', async (_req, res) => {
    const row = await one('SELECT COUNT(*) AS n FROM restaurants');
    // The provider block is the deployment's own answer to "which brain is
    // answering, and did it fall back?" - it is what makes a misconfigured key
    // visible from outside instead of as a 500 in the chat.
    res.json({ ok: true, restaurants: Number(row?.n ?? 0), provider: providerName(), model: modelName(), provider_status: providerStatus(), time: nowIso() });
  });

  /* ------------------------------------------------------------- accounts --- */

  app.post('/api/auth/signup', async (req, res) => {
    const { email, password, name, diet, allergens, city, budget, address_line } = req.body ?? {};
    if (!email || !password || String(password).length < 6) return fail(res, 400, 'INVALID_INPUT', 'email and a password of at least 6 characters are required');
    if (await findUserByEmail(email)) return fail(res, 409, 'EMAIL_TAKEN', 'That email is already registered');
    const user = await createUser({ email, password, name, diet, allergens, city, budget, address_line });
    const session = await issueToken(user.id, { kind: 'session', ttlDays: 30 });
    setSession(res, session.token);
    res.status(201).json({ ok: true, user: { id: user.id, email: user.email }, profile: await getProfile(user.id) });
  });

  app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body ?? {};
    const user = await findUserByEmail(email ?? '');
    if (!user || !verifyPassword(password ?? '', user.password_salt, user.password_hash)) {
      return fail(res, 401, 'BAD_CREDENTIALS', 'Email or password is wrong');
    }
    const session = await issueToken(user.id, { kind: 'session', ttlDays: 30 });
    setSession(res, session.token);
    res.json({ ok: true, user: { id: user.id, email: user.email }, profile: await getProfile(user.id) });
  });

  app.post('/api/auth/logout', async (req, res) => {
    const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (cookie) await revokeToken(cookie);
    res.setHeader('set-cookie', `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
    res.json({ ok: true });
  });

  app.get('/api/me', requireUser, async (req, res) => {
    res.json({ ok: true, profile: req.profile, preferences: await getPreferences(req.user.user_id) });
  });

  app.patch('/api/me', requireUser, async (req, res) => {
    const allowed = ['name', 'address_line', 'city', 'diet', 'allergens', 'budget'];
    const patch = {};
    for (const key of allowed) if (req.body?.[key] !== undefined) patch[key] = req.body[key];
    if (patch.diet && !DIETS.includes(patch.diet)) return fail(res, 400, 'INVALID_DIET', `diet must be one of ${DIETS.join(', ')}`);
    const profile = await updateProfile(req.user.user_id, patch);
    res.json({ ok: true, profile });
  });

  /** A bearer token for the MCP server, for the signed-in user. */
  app.post('/api/tokens/mcp', requireUser, async (req, res) => {
    const t = await issueToken(req.user.user_id, { kind: 'mcp', ttlDays: 30, label: 'web' });
    res.json({ ok: true, token: t.token, expires_at: t.expires_at, mcp_url: `${process.env.PUBLIC_BASE_URL ?? ''}/mcp` });
  });

  /**
   * The evaluation entry point required by the brief.
   * Creates a fresh user with the given profile and returns a bearer token that
   * works against /mcp. No auth required, because a grader cannot sign in.
   */
  app.post('/api/eval/token', async (req, res) => {
    const body = req.body ?? {};
    const diet = DIETS.includes(String(body.diet ?? '').toLowerCase()) ? String(body.diet).toLowerCase() : 'veg';
    const allergens = Array.isArray(body.allergens) ? body.allergens.map(String) : [];
    const city = normaliseCity(body.city ?? 'Bengaluru');
    const budget = body.budget != null && body.budget !== '' ? Number(body.budget) : null;
    if (!Number.isFinite(Number(budget ?? 0))) return fail(res, 400, 'INVALID_BUDGET', 'budget must be a number');
    // The eval path cleans up after itself: an account nobody signs into again should
    // not sit in the database for ever.
    await maybePruneEvalUsers().catch(() => {});
    const email = `eval-${crypto.randomBytes(6).toString('hex')}@twiggy.test`;
    const user = await createUser({
      email,
      name: 'Eval user',
      diet,
      allergens,
      city,
      budget,
      address_line: `12 Test Residency, ${city}`,
      isEval: true,
    });
    const token = await issueToken(user.id, { kind: 'mcp', ttlDays: 30, label: 'eval' });
    res.status(201).json({
      token: token.token,
      user_id: user.id,
      expires_at: token.expires_at,
      mcp_url: `${process.env.PUBLIC_BASE_URL ?? ''}/mcp`,
      profile: await getProfile(user.id),
    });
  });

  /* ------------------------------------------------------------- catalogue -- */

  app.get('/api/restaurants', requireUser, async (req, res) => {
    const result = await searchRestaurants({
      profile: req.profile,
      city: req.query.city,
      cuisine: req.query.cuisine,
      query: req.query.q,
      max_price: req.query.max_price ? Number(req.query.max_price) : undefined,
      min_price: req.query.min_price ? Number(req.query.min_price) : undefined,
      min_rating: req.query.min_rating ? Number(req.query.min_rating) : undefined,
      max_eta_minutes: req.query.max_eta ? Number(req.query.max_eta) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 12,
    });
    res.json({ ok: true, ...result });
  });

  app.get('/api/restaurants/:id/menu', requireUser, async (req, res) => {
    const menu = await getMenu(req.params.id, req.profile);
    if (!menu) return fail(res, 404, 'RESTAURANT_NOT_FOUND', 'No such restaurant');
    res.json({ ok: true, ...menu });
  });

  /* ------------------------------------------------------------------ cart -- */

  app.get('/api/special', requireUser, async (req, res) => {
    try {
      res.json({ ok: true, ...(await getDailySpecial(req.profile)) });
    } catch (err) {
      res.json({ ok: false, special: null, error: { message: err.message } });
    }
  });

  app.get('/api/cart', requireUser, async (req, res) => res.json({ ok: true, ...(await getCartView(req.user.user_id, req.profile)) }));

  app.post('/api/cart/items', requireUser, async (req, res) => {
    try {
      const cart = await addToCart(req.user.user_id, req.profile, req.body ?? {});
      res.json({ ok: true, ...cart });
    } catch (err) {
      if (err instanceof CartError) return fail(res, err.code === 'GUARDRAIL_BLOCKED' ? 422 : 400, err.code, err.message, err.extra);
      throw err;
    }
  });

  app.patch('/api/cart/items/:dishId', requireUser, async (req, res) => {
    try {
      const cart = await updateLine(req.user.user_id, req.profile, { dish_id: req.params.dishId, qty: req.body?.qty });
      res.json({ ok: true, ...cart });
    } catch (err) {
      if (err instanceof CartError) return fail(res, 400, err.code, err.message, err.extra);
      throw err;
    }
  });

  app.delete('/api/cart/items/:dishId', requireUser, async (req, res) => {
    try {
      res.json({ ok: true, ...(await removeLine(req.user.user_id, req.profile, { dish_id: req.params.dishId })) });
    } catch (err) {
      if (err instanceof CartError) return fail(res, 400, err.code, err.message, err.extra);
      throw err;
    }
  });

  app.delete('/api/cart', requireUser, async (req, res) => res.json({ ok: true, ...(await clearCart(req.user.user_id, req.profile)) }));

  /* ---------------------------------------------------------------- orders -- */

  app.post('/api/orders/preview', requireUser, async (req, res) => {
    const result = await previewOrder(req.user.user_id, req.profile, { stated_budget: req.body?.stated_budget });
    res.status(result.ok ? 200 : 422).json(result);
  });

  app.post('/api/orders', requireUser, async (req, res) => {
    const result = await placeOrder(req.user.user_id, req.profile, req.body ?? {});
    res.status(result.ok ? 201 : 422).json(result);
  });

  app.get('/api/orders', requireUser, async (req, res) => res.json({ ok: true, orders: await listOrders(req.user.user_id, 20) }));

  app.get('/api/orders/:id', requireUser, async (req, res) => {
    const result = await trackOrder(req.user.user_id, { order_id: req.params.id });
    res.status(result.ok ? 200 : 404).json(result);
  });

  app.post('/api/orders/:id/cancel', requireUser, async (req, res) => {
    const result = await cancelOrder(req.user.user_id, { order_id: req.params.id, reason: req.body?.reason });
    res.status(result.ok ? 200 : 422).json(result);
  });

  app.get('/api/violations', requireUser, async (req, res) => res.json({ ok: true, by_rule: await countViolations(req.user.user_id) }));

  /* ------------------------------------------------------------------ chat -- */

  /**
   * Streaming chat. Server-sent events, one JSON object per line, so the browser
   * hears about a tool call as it happens - it logs the trace to the console and
   * draws the answer from the events it has.
   */
  app.post('/api/chat', requireUser, async (req, res) => {
    const text = String(req.body?.text ?? '').slice(0, 800);
    if (!text.trim()) return fail(res, 400, 'EMPTY_MESSAGE', 'Say something');
    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-10) : [];

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    const emit = (event) => send(event);

    try {
      // A diet stated in the conversation is a change to the profile, not a passing
      // mood: the cart guardrail reads the profile, so answering "non veg" without
      // saving it means the next dish would still be refused as a veg-only account.
      const stated = statedDiet(text);
      let profile = req.profile;
      if (stated && stated !== profile.diet) {
        profile = await updateProfile(req.user.user_id, { diet: stated });
        send({ type: 'profile', profile });
      }
      const result = await runAgent({ userId: req.user.user_id, profile, text, history, emit });
      send({
        type: 'final',
        reply: result.reply,
        // The rows the bubble draws under the answer: the tool result's own
        // restaurants or dishes, so the list can never disagree with the search.
        cards: result.cards ?? null,
        meta: {
          provider: result.provider,
          model: result.model,
          latency_ms: result.latency_ms,
          cost_usd: result.cost_usd,
          calls: result.calls?.length ?? 0,
          // Present only when a model provider was configured but the answer came
          // from the stub: the failure is visible instead of silent.
          requested_provider: result.requested_provider ?? null,
          fallback_reason: result.fallback_reason ?? null,
          // Set when the model's own reply contradicted its tool results and was
          // replaced by the answer built from them.
          contradiction: result.contradiction ?? null,
          // Which providers were tried this turn, in order, and why each was dropped.
          attempts: result.attempts ?? [],
          stopped_after_change: result.stopped_after_change ?? false,
        },
      });
      send({ type: 'cart', cart: await getCartView(req.user.user_id, req.profile) });
    } catch (err) {
      send({ type: 'error', message: err.message });
    } finally {
      res.end();
    }
  });

  /* ------------------------------------------------------------------- MCP -- */

  /**
   * MCP over Streamable HTTP, stateless: every request builds a server bound to
   * the caller's token. No session table, no shared memory, so this survives a
   * serverless host and cannot leak one user's cart into another's request.
   */
  app.all('/mcp', async (req, res) => {
    const token = bearerFrom(req.headers.authorization);
    if (!token) {
      return res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Missing bearer token. Get one from POST /api/eval/token.' } });
    }
    const resolved = await resolveToken(token);
    if (!resolved) {
      return res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Invalid or expired token.' } });
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      return res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'This MCP server is stateless: POST JSON-RPC to /mcp.' } });
    }
    const server = createMcpServer(resolved.user_id);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: err.message } });
    }
  });

  /* --------------------------------------------------------------- static --- */

  const publicDir = path.resolve(import.meta.dirname, '../../public');
  // No long cache on the assets: the deploy window is five weeks and a stale
  // stylesheet after a deploy is a bug that looks like a design failure.
  app.use(express.static(publicDir, { extensions: ['html'], maxAge: 0, etag: true }));
  app.get('*splat', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path === '/mcp') return next();
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error('[error]', err?.message);
    if (res.headersSent) return res.end();
    // A body the server cannot parse is the caller's mistake, not ours. It used
    // to come back as 500 INTERNAL, which reads like a broken server.
    if (err instanceof SyntaxError && err.status >= 400 && err.status < 500) {
      return res.status(400).json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON' } });
    }
    res.status(500).json({ ok: false, error: { code: 'INTERNAL', message: err?.message ?? 'Something broke' } });
  });

  return app;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const [k, ...rest] = part.split('=');
    if (!k) continue;
    out[k.trim()] = decodeURIComponent(rest.join('=').trim());
  }
  return out;
}

function setSession(res, token) {
  const attrs = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=2592000'];
  if (isProd) attrs.push('Secure');
  res.setHeader('set-cookie', attrs.join('; '));
}
