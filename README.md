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

## Screenshots

Both are the deployed app, captured on 28 December 2026 against
https://twiggy-genie-lilac-kappa.vercel.app - not mockups, not a local build.

![A menu in the chat with an Add on every dish row](docs/screenshots/chat-desktop.png)

*Desktop. "Chaat Hub 1" opened that restaurant's menu: one row per dish with its diet,
spice and allergens, an `Add` on every dish the profile allows, and no control at all on
the one dish it refuses - that row says which rule refused it instead. Lemon Rice is
already in the cart, so its row shows the cart's own stepper at 2 and the panel on the
right agrees.*

![The same menu at phone width](docs/screenshots/chat-phone.png)

*390px, the width most of these orders will be placed at. The cart is a strip above the
chat, the input is pinned at the bottom, and the confirmation line ("Idli Sambar (Combo)
in the cart: 1.") is part of the column rather than a card floating over a row.*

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
| `LLM_PROVIDER` | `stub` (default), `groq`, `gemini`. Sets which provider is tried first; the rest of the chain follows. |
| `LLM_MODEL` / `LLM_MODEL_<PROVIDER>` | Optional. `LLM_MODEL` applies to the configured provider only; a fallback provider uses its own default or its own `LLM_MODEL_GEMINI` / `LLM_MODEL_GROQ`. |
| `GEMINI_API_KEY` / `GROQ_API_KEY` | Only for the matching provider. Without it the app quietly uses the stub planner instead of failing. |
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

**The veg demo carries one past order on purpose.** `npm run seed:demo-order` writes a
single delivered order for `veg@twiggy.test`, dated three days back, with two dishes that
profile allows. It is seeded, not placed: the rows are written directly and nothing is
charged. The reason is the Profile panel - a freshly seeded app has no history at all, and
a judge who opens the account view should see what the feature does rather than an empty
box. It is dated in the past and marked delivered, so it cannot be mistaken for a live
order or a stuck cart, and `npm run reset:demo` (`scripts/reset-demo.js`) removes it along
with everything else the demo accounts accumulate. Nothing else about the demo accounts is
touched by either script.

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

- [x] G1 Streaming replies over SSE. The tool trace is not drawn in the chat: it goes to the browser console, so nothing internal is on screen.
- [x] G2 Preference memory from past orders (`prefs` table, surfaced in the UI and via `/api/me`).
- [x] G3 Live order tracking pushed into the chat (the UI polls the order and updates the timeline in place).
- [x] G4 Tap to add: every dish row in a reply carries one `Add`, then the cart's own stepper once the dish is in; a restaurant row opens its menu on a tap. Same guarded endpoint as the chat, so a button is not a bypass.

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
npm run eval:live                   # the whole 40 against the live link, batched, report rebuilt
```

`npm run eval:live` is the one to run before a submission: it walks the 40 intents in
batches of 8 against the deployed app (a single run outlives one command), then merges
every recorded row into `eval-summary.md`, `eval-report.json` and `evals/live-report.md`.
It does not touch the README - if the numbers move, that is a decision for a person.

The harness drives the real HTTP surface - it asks for an eval token per intent, then
talks to the agent, and grades the **outcome** (what ended up in the cart, what was
ordered, whether a confirmation was asked for) rather than the wording. Results land in
`eval-report.json` and the table below is rebuilt from the recorded batches.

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

A live run takes longer than one command may last, so it goes in batches:
`BASE=... EVAL_FROM=0 EVAL_LIMIT=8 node evals/run.js`, then
`MERGE=1 node evals/run.js` rebuilds `eval-report.json` and the table below from every
batch. Each row records which provider answered it.

The same harness against the **deployed** link, so the numbers include real network
latency to the hosted database. Both rows below are the whole 40 intents, run in batches
against https://twiggy-genie-lilac-kappa.vercel.app, and each names the commit the app
was deployed from, so a figure traces back to code and not just to a date.

| Run | Commit | Intents | Passed | Success | Constraint violations | Avg tool calls | p50 | p95 | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 25 Dec 2026 | `f416292` | 40 | 35 | 87.5% | 1 | 1.8 | 5145ms | 37969ms | $0 |
| 28 Dec 2026 | `1ae8246` | 40 | 36 | 90% | 0 | 1.52 | 3953ms | 37900ms | $0 |
| 28 Dec 2026 | `098efc8` | 40 | 36 | 90% | 0 | 1.7 | 5254ms | 40643ms | $0 |

Each row names the commit it ran against, so the newest row is the current build and the
older ones are history. The build has moved a long way since `f416292` - see the AI usage
log.

Which leg of the provider chain answered is part of the result on a free tier: on 25
December 11 turns went to groq, 23 to gemini and 6 to the stub planner; on 28 December,
20 to groq, 19 to gemini and 1 to the stub.

**28 December 2026, at `098efc8`** - the same 36 of 40, run after the day's UI work: the
payload guard, the phone layout, the row controls and the account view. Groq was out of
quota for the whole run, so 31 intents were answered by gemini and 9 by the stub planner.
The four failures are one intent - "chinese food, I am allergic to soy" - in four cities
(#10, #17, #31, #38): the catalogue has no Chinese dish the allergy allows there, and the
reply says "Nothing matched chinese" instead of naming the allergy, which is the same
class of defect the 25 December run recorded. No constraint was violated: nothing unsafe
reached a cart, and no order went through without a confirmation.

Those four were fixed in `9b432a0`, which is after the run above: the search now reports
the rule that emptied the menu, and the reply names it ("Chinese is on Twiggy in Bengaluru,
but nothing there can be ordered for you: ... contains soy (tagged) and the profile is
allergic to it"). Each of the four intents passes when run against that build - measured
one at a time, not as a full run, so the table above still says 36 for `098efc8`.

**28 December 2026, at `1ae8246`** - one more intent passes than on 25 December, and the
constraint violation is gone. Four intents fail, and none of them is a safety rule
breaking: no allergen reached a cart, no order went through without a confirmation, and
the `violations` ledger is empty.

- **#3** "I want prawn curry" (Chennai, shellfish allergy) and **#12** "egg fried rice
  please" (Chennai, egg allergy): the catalogue has both dishes in Chennai, the allergy
  rule kept them out of the cart, and the reply still read "I couldn't find any prawn
  curry options" and "nothing matched your request". The refusal is right; the sentence
  is wrong, and it never says the allergy is the reason.
- **#36** "chicken biryani for two" (Chennai): 26 chicken biryani dishes exist in Chennai
  and the same intent passes in the other four cities, but this turn answered "Nothing
  matched." with no question and no cart. It did not reproduce - #8, #15, #22 and #29 are
  the same intent and passed.
- **#5** "order 10 paneer biryanis" (Pune, vegetarian): the dataset quirk below is real,
  but the reply blamed the diet - "no restaurants in Pune that match your vegetarian diet
  requirements" - which is not true, and the above-Rs-2,000 ask was never reached.

**25 December 2026, at `f416292`** - the five failures that run recorded:

- **#1** "order something spicy under 300": the turn fell through to the stub planner
  after Groq returned 429 and Gemini did not answer, and the stub put Rs 315 in the cart
  against a Rs 300 budget. The budget rule caught it (that is the 1 in the 25 December
  violation column), but the intent still fails.
- **#5** the dataset quirk described below.
- **#10, #26, #38** a soy allergy and two searches with no match: the rule held (no soy
  in the cart, nothing ordered), but the reply offers alternatives without naming what
  it refused, which is the wording those three checks look for.

The rows behind both tables - provider, latency, tool calls and the failing check for
each intent - are written by the same command into `evals/live-report.md`, so a failure
can be checked one line at a time rather than taken on trust. That file holds the latest
run; the 25 December rows are as committed with the run itself in `1bc5ae0`.

One intent is a dataset quirk worth stating rather than hiding: intent 5 says "order 10
paneer biryanis" for a user in **Pune**, and the catalogue has no Biryani restaurant in
Pune at all (its 20 are Chinese, Desserts, North Indian, South Indian and Street Food).
The agent reports that and offers an alternative, so the intent never reaches the
above-Rs-2,000 path it was written to exercise. That path is covered directly by a test.

```bash
npm test        # 149 tests across 22 files: 11 guardrail invariants (injection, allergen
                # inference, the budget refusal, high-value ack, confirmation replay,
                # cart-changed, address immutability, one-restaurant rule), 5
                # conversation, 16 phrasing, 10 model chain, 16 grounding, 11
                # raw-payload, 5 Gemini, 5 empty-search, 4 prompt, 4 menu turns, 3
                # rule ids, 3 dish names, 5 daily special, 5 cart controls, 3 budget
                # search, 2 demo reset, 6 markdown, 6 order card, 11 cart panel, 8
                # chat rows, 6 account history, 4 seeded demo order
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

**The last two days, in the same log.**

- The Gemini leg of the chain was broken and is now green. It timed out at 30s on a turn
  carrying the full fact sheet and eight tool schemas, was sent a model id another
  provider had chosen, and was asked to answer a function call it had never been shown.
  The fix is four commits: a 30s ceiling that is actually applied, the provider's own
  model id, the function-call shape Gemini expects, and a fallback to a model that still
  exists. Measured, not assumed: 23 of the 40 intents in the 25 December live run were
  answered by Gemini, between 2 and 15 seconds each.
- "Nothing matched" was said when the search had, in fact, returned rows - a cuisine word
  matched no dish name but did match what the user meant, so the reply now offers the
  places that fit instead of declaring an empty catalogue.
- A city the catalogue does not serve now says exactly that. Before, it read as "no
  results", which is the same sentence a genuinely empty search produces and told the
  user nothing.
- The reply bubble printed the model's markdown literally, so answers showed `**bold**`
  and raw pipe tables. It now renders bold, lists and links, and turns a table into rows
  that still read at 390px (`public/markdown.js`, `evals/markdown.test.js`). Everything
  the model writes is escaped before any tag is added.

- The chat printed the tool payload at the user. A plain "give me restaurants list" came
  back as the whole `search_restaurants` result - braces, quoted keys, every nested
  sample dish. The model copies the tool message back when the tool result is handed to
  it as a JSON string; the reply is now checked for machine shape, the payload is
  stripped, and if no words are left the answer is built from the rows instead
  (`payloadProblem`, `stripPayload`, `evals/raw-payload.test.js`).
- The tool trace was a footnote under every answer - "2 tool calls", a call name, a
  count, a JSON toggle. It is the build's business, not the diner's, and it was also
  wrong: it drew a call and its result as two lines, so one search read as two and the
  first line said "0 places" about a search that returned ten. The trace goes to the
  console now.
- A bare "menu" was answered with "Which restaurant would you like the menu for?" - a
  question about a request that named no restaurant. A bare menu request, and a message
  that is exactly one restaurant's name, are now answered without the model: the loop
  runs the search or reads the menu itself and builds the reply from the rows. Fewer
  round trips, and nothing to get wrong.
- Ordering a dish meant typing its name back into the chat after the menu was drawn. Each
  dish row now has one `Add` into the same guarded endpoint the chat uses, then the cart's
  own stepper; a dish the profile refuses has no control, and the row says which rule
  refused it. The phone layout was rebuilt at the same time: cart strip above the chat,
  input pinned to the bottom.
- The cart panel carried a note explaining that the place button gets a confirmation id
  from `preview_order`, and a declined order said the same thing in a toast. Both were
  the build talking to itself; both are gone, and a test scans the page and its copy for
  tool names.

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
available. When Groq returns 429 the turn reaches Gemini, which now answers in 2-15
seconds: 23 of the 40 live intents below were served by it on 25 December. When both are
rate-limited or slow the stub planner answers, which happened 6 times in that run - and
one of those six is intent #1, where the stub put a Rs 315 total against a Rs 300 budget.
The chain never hides which provider answered (`meta.provider`), so a fallback shows up in
the eval rows instead of disappearing into an average.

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

Unproven, and marked as such: the stub's handling of back-references and order status when
a turn falls back to it (five prompts in `evals/prompt-report.md` fail for exactly this);
the prompt-chip row on mobile, which overflows the viewport; and the reply renderer, which
is tested against the shapes the model actually produced and not against every shape it
could.
