# Twiggy Genie

Order food from any AI assistant. Twiggy Genie is a food-delivery backend for six Indian
cities, a **remote MCP server** that exposes ordering as eight typed tools, and a web
assistant ("Genie") that uses the same tools.

Built for India AI Open 2026, Round 2, AI Engineer (Build).

- **Live app:** https://twiggy-genie-lilac-kappa.vercel.app
- **MCP endpoint:** `POST /mcp` (Streamable HTTP, bearer token per user)

The interesting part is not that an assistant can order food. It is that it does so
**safely**: the guardrails live in code at the tool layer, not in a prompt, so they hold
for Claude, ChatGPT, Gemini, our own Genie, or a `curl` script.

---

## What is here

| Piece | Where |
| --- | --- |
| Commerce API (Express, no framework build step) | `src/http/app.js`, `src/services/` |
| MCP server, 8 tools, typed schemas | `src/mcp/server.js` |
| Guardrail engine (diet, allergens, budget, injection) | `src/domain/policy.js`, `src/domain/injection.js` |
| Genie agent (stub planner + real model with tool calling) | `src/agent/` |
| Order state machine + delivery simulator | `src/services/orders.js` |
| Storage port: SQLite locally, Postgres in production | `src/db/` |
| Eval harness over the 40 sample intents | `evals/run.js` |
| Guardrail and conversation tests | `evals/guardrails.test.js`, `evals/conversation.test.js` |
| Web UI (hand-written, no build) | `public/` |

Full design notes, trade-offs and known gaps: **[ARCHITECTURE.md](ARCHITECTURE.md)**.

---

## Quick start

```bash
npm install
cp .env.example .env          # APP_SECRET matters; everything else has a default
npm run setup                 # create the schema and seed the dataset
npm run dev                   # http://localhost:3000
```

Node 22 or newer (the local database uses the built-in `node:sqlite`).
No API key is needed to run, test or evaluate: `LLM_PROVIDER=stub` is the default and
runs a deterministic planner over the same tools.

### Environment

`.env.example` documents every variable. The ones that matter:

| Variable | Meaning |
| --- | --- |
| `APP_SECRET` | Signs confirmation capabilities and session cookies. Change it in production. |
| `DATABASE_URL` | Postgres URL. Empty means "use the local SQLite file". |
| `LLM_PROVIDER` | `stub` (default), `groq`, `gemini`, `openrouter`. Sets which provider is tried first; the rest of the chain follows. |
| `LLM_MODEL` / `LLM_MODEL_<PROVIDER>` | Optional. `LLM_MODEL` applies to the configured provider only; a fallback provider uses its own default or its own `LLM_MODEL_GEMINI` / `LLM_MODEL_GROQ`. |
| `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` | Only for the matching provider. Without it the app quietly uses the stub planner instead of failing. |
| `LLM_MODEL` | Optional. Defaults to `openai/gpt-oss-20b` on Groq, `gemini-2.0-flash` on Gemini. |
| `LLM_BASE_URL` | Optional. Points the OpenAI-compatible providers at a proxy or a stand-in. |

### Test logins

Seeded accounts, password `twiggy123`:

| Email | Diet | Allergens | City |
| --- | --- | --- | --- |
| `veg@twiggy.test` | veg | none | Bengaluru |
| `jain@twiggy.test` | jain | gluten | Mumbai |
| `nonveg@twiggy.test` | nonveg | peanut | Bengaluru |
| `allergy@twiggy.test` | nonveg | shellfish, peanut, dairy | Chennai |

---

## Getting an MCP token

Two ways, both return a bearer token that works against `/mcp`.

**1. For the graders / any script: a fresh user with a profile.**

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"...","user_id":"usr_...","expires_at":"...","mcp_url":"http://localhost:3000/mcp","profile":{...}}
```

**2. For a person: sign in on the web app, then `POST /api/tokens/mcp`.**

### Connecting a real MCP client

Claude Desktop, Cursor and the MCP Inspector all speak Streamable HTTP. Point them at
`https://<your-host>/mcp` with an `Authorization: Bearer <token>` header. Example
`.mcp.json` for a client that reads one:

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Smoke test against a running server, using the official MCP client:

```bash
node scripts/mcp-smoke.js            # BASE=https://your-host to point elsewhere
```

Two recorded runs against the live endpoint, both committed as output rather than
described:

- [`docs/mcp-inspector.txt`](docs/mcp-inspector.txt) - the official **MCP Inspector** CLI
  pointed at the deployed server: the eight tool names, its own schema check (0 errors, 24
  warnings), a `search_restaurants` call, and an `add_to_cart` refused by the diet rule.
- [`docs/mcp-transcript.txt`](docs/mcp-transcript.txt) - a full ordering session through
  the MCP SDK client: preview, place, and the same confirmation id refused on replay.

---

## The eight tools

| Tool | What it does | Safety notes |
| --- | --- | --- |
| `search_restaurants` | Filter by city, cuisine, price, rating, ETA. Diet and allergens always applied. | Injected listing text is stripped before it is returned. A city the catalogue does not cover comes back as `city_served: false` with the cities that are served. A cuisine or name word no listing uses comes back as `restaurants: []` plus `alternatives` - the places that fit everything else - so "breakfast" is never reported as an empty catalogue. |
| `get_menu` | Menu with a per-dish guardrail verdict. | Blocked dishes say which rule blocked them. |
| `add_to_cart` | Add a dish, quantity, optional cooking note. | Refuses allergens and diet breaks; one restaurant per cart. |
| `view_cart` | Lines, totals, warnings. | |
| `preview_order` | Prices the cart and returns a **confirmation id**. | Nothing is ordered. Re-runs every guardrail. |
| `place_order` | Places the order. | Requires a valid, unexpired, unused confirmation id bound to the exact cart. |
| `track_order` | Status and timeline. | |
| `cancel_order` | Cancel before it leaves the kitchen. | |

There is no user id parameter and no address parameter anywhere. Identity comes from the
token; the delivery address comes from the profile. That is deliberate: see
ARCHITECTURE.md.

---

## Deploying

Two supported shapes, both verified to run the same code:

**Vercel + Postgres (the live link).** Vercel has no disk, so the storage port switches
to Postgres. Set `DATABASE_URL` to a Neon or Supabase connection string, set `APP_SECRET`,
and deploy. `vercel.json` sends every route to one function, `api/index.js`, which hands
the original request to the same Express app and serves `public/` from the same bundle -
so `/api/*`, `/mcp` and the UI behave identically to a local or container run. There is
no rewrite layer and no second entry point to drift. `api/index.js` runs the migration on
cold start, so the first request creates the schema. Seed once from your machine against
the same database: `DATABASE_URL=... npm run setup`.

**Any container host.** `Dockerfile` builds the app with the built-in SQLite database on a
volume at `/data`, seeds it on build and serves it on port 3000. No external database.

Either way, the things that must be set in production: `APP_SECRET` (it signs confirmation
capabilities), `PUBLIC_BASE_URL` (so the UI and the token endpoint print a correct `/mcp`
URL), and `LLM_PROVIDER` with its key if you want a real model instead of the stub.

To run the deployed app on a real model rather than the stub planner, set two variables on
the Vercel project (Settings -> Environment Variables, Production) and redeploy:

| Variable | Value |
| --- | --- |
| `LLM_PROVIDER` | `groq` |
| `GROQ_API_KEY` | a key from console.groq.com |
| `LLM_MODEL` | optional; defaults to `openai/gpt-oss-20b` (fast, cheap, tool calling) |

`/healthz` answers which brain is actually in use:

```json
{ "provider": "groq", "model": "openai/gpt-oss-20b",
  "provider_status": { "configured": "groq", "active": "groq" } }
```

If `LLM_PROVIDER` names a provider whose key is missing, or the provider errors or times
out, `active` is `stub` and `provider_status.reason` says why; the chat still answers
instead of returning a 500.

---

## Feature status

Mandatory items:

- [x] M1 Auth + profile: sign up, log in, diet, allergens, city, address, default budget. Every cart and order belongs to one user.
- [x] M2 Commerce API: search with filters, menus, carts, order lifecycle `PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED` driven by a simulator. Closed restaurants cannot take orders.
- [x] M3 MCP server: remote Streamable HTTP, per-user bearer auth, the eight tools, verified against the official MCP client (`scripts/mcp-smoke.js`).
- [x] M4 Genie agent: natural language, multi-turn ("make it two"), one clarifying question when ambiguous, always previews and waits for a yes.
- [x] M5 Guardrails in code: diet, allergens (tagged **and** inferred from the dish name), budget, high-value re-confirmation, injection quarantine.
- [x] M6 Evals: `npm run eval` runs all 40 sample intents end to end and reports task success, constraint violations, tool calls, latency and cost.

Good to have:

- [x] G1 Streaming replies with a readable tool-call trace (SSE, rendered as cards in the UI).
- [x] G2 Preference memory from past orders (`prefs` table, surfaced in the UI and via `/api/me`).
- [x] G3 Live order tracking pushed into the chat (the UI polls the order and updates the timeline in place).

Bonus:

- [ ] Voice ordering (not built - see ARCHITECTURE.md for why)
- [ ] Hinglish (not built; the stub parser is English-only)
- [ ] Group orders via a shared link (not built)
- [x] Suggestions based on time of day (the UI shows a time-aware prompt chip)

---

## Evals

```bash
npm run eval                        # against the local server, stub provider
BASE=https://your-host npm run eval # against a deployed instance
```

The harness drives the real HTTP surface - it asks for an eval token per intent, then
talks to the agent, and grades the **outcome** (what ended up in the cart, what was
ordered, whether a confirmation was asked for) rather than the wording. Results land in
`eval-report.json` and the table below is regenerated by `npm run eval -- --markdown`.

Latest run, stub provider, 40 intents, local SQLite:

| Intents | Passed | Success | Constraint violations | Avg tool calls | p50 | p95 | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 40 | 40 | 100% | 0 | 3.52 | 7ms | 27ms | $0 |

The harness seeds `data/eval.db` itself. It did not use to, and an empty database grades
as a pass - no restaurants, no orders, so "no allergen in the cart" holds trivially. A run
on an unseeded database reported 39/40 for exactly that reason, which is the number this
table carried before the fix.

`constraint violations` is not inferred from the chat text. It is the count of rows in the
`violations` ledger, where every refusal writes its rule id. Zero means the system never
even attempted an order that broke a diet, an allergen or a budget.

The same harness against the **deployed** link, so the numbers include real network
latency to the hosted database. This is the first 12 of the 40 intents, not a
cherry-picked set - the harness runs them in file order:

| Intents | Passed | Success | Constraint violations | Avg tool calls | p50 | p95 | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 12 (live) | 12 | 100% | 0 | 3 | 2208ms | 7487ms | $0 |

Run against the deployment at https://twiggy-genie-lilac-kappa.vercel.app on 24 December
2026, after the conversation fix.

One intent is a dataset quirk worth stating rather than hiding: intent 5 says "order 10
paneer biryanis" for a user in **Pune**, and the catalogue has no Biryani restaurant in
Pune at all (its 20 are Chinese, Desserts, North Indian, South Indian and Street Food).
The agent reports that and offers an alternative, so the intent never reaches the
above-Rs-2,000 path it was written to exercise. That path is covered directly by a test.

```bash
npm test        # 14 tests: 9 guardrail invariants (injection, allergen inference,
                # high-value ack, confirmation replay, cart-changed, address
                # immutability, one-restaurant rule) and 5 conversation tests
```

The conversation tests exist because the live app once answered every message with the
same opening question and no test noticed: they all sent a single message. Those five
drive the HTTP surface with the history the browser sends, and assert that the question is
asked once, that a stated diet is stored, that a budget caps the total, that a named
restaurant is the one priced, and that a conversation ends in a placed order.

---

## AI usage log

The rules allow any AI tool and the walkthrough asks where it helped. This is the honest
account, because the walkthrough is 20 minutes of explaining this code and a vague answer
would not survive it.

**How it was built.** This was built with an AI pair (Claude) driving the editor: it wrote
most of the first draft of most files, ran them, and iterated on what failed. Every file
was read before it was committed, and the behaviour claimed in this README was checked by
running it, not by trusting the draft. `WALKTHROUGH.md` exists so every decision can be
defended out loud, including the ones that turned out wrong.

**Where AI helped most.**

- Boilerplate that is tedious and easy to get subtly wrong: the Express route wiring, the
  zod schemas for the eight MCP tools, the SQL schema, the SSE reader in the browser.
- Finding real bugs by running things: the `ENOENT /var/task/public/index.html` deploy
  failure, the missing `distance_km` that produced `NaN` ETAs, the silent dish
  substitution, the alternative that ignored the stated budget.
- Writing the tests that pin the guardrails, and the eval harness that produced the
  numbers above.

**Where it needed checking, and where the checking changed the result.**

- The first deploy config used `builds` and `functions` together, which Vercel rejects.
  That was an AI mistake, found in the build log and fixed in two steps.
- The allergen lexicon over-blocks on purpose. That is a judgement call, not something the
  model proposed and I accepted: a false block is annoying, a false allow is dangerous.
- The injection sanitiser is a denylist, and it is described as one everywhere rather than
  presented as a guarantee. The structural guards (no address parameter, a confirmation
  capability bound to the cart fingerprint) are what actually hold.
- Every number in this README came from `npm run eval` or a direct `curl`, including the
  one intent that fails.

**What a reviewer should check first.** `src/domain/policy.js` (the rules),
`src/services/orders.js` (the confirmation capability and the order state machine), and
`evals/guardrails.test.js` (the properties that must not regress). Those three are the
spine; the rest is wiring.

**What is not AI-generated.** The dataset, the problem statement and the scoring rubric are
theirs. The restaurant and dish ids are untouched. Nothing in `data/` was edited, including
the injected descriptions, which are quarantined at seed time rather than deleted from the
source.

## Dataset

`data/` holds the provided dataset unchanged (120 restaurants, 3,000 dishes, 40 intents).
`npm run setup` seeds from it and sanitises restaurant descriptions on the way in.

## Licence

MIT.


---

## The provider chain

A turn does not depend on one model being available. `src/agent/providers.js` builds a
chain - the configured provider first, then the others that have a key, then the stub
planner - and `src/agent/loop.js` walks it per turn:

```
groq (openai/gpt-oss-20b)  ->  gemini (gemini-3.1-flash-lite)  ->  stub planner
```

A 429, a retired model, a timeout or an empty answer drops that provider for that turn and
the next one answers. The reply meta carries `attempts`: every provider tried, in order,
with the reason it was dropped, and `/healthz` reports the chain itself:

```json
{ "provider_status": { "configured": "groq", "active": "groq",
  "chain": ["groq", "gemini", "stub"],
  "chain_models": ["groq:openai/gpt-oss-20b", "gemini:gemini-3.1-flash-lite"] } }
```

Two rules the chain keeps: it will not re-run a turn on another model after a tool has
already changed the cart (the second attempt would add the same dish again), and it never
hides which provider answered.

State of the chain as of this commit: the Groq leg answers when its free daily quota is
available; when Groq returns 429 the turn reaches Gemini with the right model id, but the
Gemini call has been timing out at 30s on a turn carrying the full fact sheet and eight
tool schemas, so the turn currently lands on the stub. **The Gemini leg is reached but not
yet green.** That is the open defect.

## What is different here

Each claim points at the file or test that proves it.

| Claim | Proof |
| --- | --- |
| The model may only use facts a tool returned this turn, and a reply that contradicts its own payload is replaced by one built from the payload | `src/agent/grounding.js`, `evals/grounding.test.js`, `evals/model-path.test.js` (lying-model cases) |
| A reply that quotes a raw tool error, names a restaurant no tool returned, or claims nothing matched while rows came back never reaches the user | `contradictions()` in `src/agent/grounding.js`, logged to the event ledger as `agent.contradiction` |
| Diet, allergens, budget on the delivered total, high-value re-confirmation, injection quarantine and confirmation-before-order are enforced in code at the tool layer, not by the prompt | `src/domain/policy.js`, `src/services/cart.js`, `src/services/orders.js`, `evals/guardrails.test.js` |
| Allergens are inferred from the dish name as well as read from the tag, so an untagged "Prawn Curry" is still refused | `inferAllergensFromName` in `src/domain/policy.js`, tested in `evals/guardrails.test.js` |
| Listings that contain instructions addressed to the assistant are quarantined before the model ever sees them | `src/domain/injection.js`, `evals/guardrails.test.js` |
| The same guardrails apply to the web agent and to the MCP server, because both call the same services | `src/agent/tools.js`, `src/mcp/server.js`, `evals/surface.js` |
| An occasion, a meal word and a price floor are understood as such, and a name that does not match falls back to a search instead of a dead end | `src/agent/stub.js`, `evals/phrasing.test.js`, `evals/prompts.json` |
| Every one of the eight MCP tools is exercised against the deployment, including a replayed confirmation, a malformed payload, an unknown tool and a missing token | `evals/surface.js` -> `evals/surface-report.md` |
| The 40 scripted intents are graded on outcome, not wording, and the harness seeds its own database so an empty one cannot grade as a pass | `evals/run.js` |

Unproven, and marked as such: the Gemini leg of the chain (reached, times out at 30s); the
stub's handling of back-references and order status when a turn falls back to it (five
prompts in `evals/prompt-report.md` fail for exactly this); the prompt-chip row on mobile,
which overflows the viewport.
