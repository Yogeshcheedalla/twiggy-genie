/**
 * Model providers, behind one small interface.
 *
 *   chat({ messages, tools, temperature }) ->
 *     { text, tool_calls: [{ id, name, arguments }], usage: { input, output } }
 *
 * Written against fetch rather than a vendor SDK: three providers, one shape, no
 * SDK drift, and it is obvious in the walkthrough what actually goes over the wire.
 */
const DEFAULTS = {
  // gemini-2.0-flash was retired: the API answers 404. 3.8-flash is current but
  // took 31.7s to answer this prompt even with thinking off, so the fallback is
  // the flash-lite model, measured at 0.9-5.3s per step on the same payload.
  gemini: 'gemini-3.1-flash-lite',
  // Small, fast and cheap, with tool calling: a chat turn here is a handful of
  // tool calls, and gpt-oss-20b answers at roughly 1000 tokens a second.
  groq: 'openai/gpt-oss-20b',
  openrouter: 'meta-llama/llama-3.3-70b-instruct',
};

/** The environment variable each provider reads its key from. */
const KEY_VARS = {
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

/** Order in which providers are tried, each turn. */
export const PROVIDER_ORDER = ['groq', 'gemini', 'openrouter'];

/**
 * The providers that can answer right now, in the order they should be tried.
 *
 * One exhausted free tier should not take the assistant down to a rule parser:
 * the next provider with a key gets the turn instead.
 */
export function providerChain() {
  const requested = configuredProvider();
  const ordered = requested !== 'stub' && KEY_VARS[requested]
    ? [requested, ...PROVIDER_ORDER.filter((p) => p !== requested)]
    : [...PROVIDER_ORDER];
  const withKeys = ordered.filter((p) => KEY_VARS[p] && process.env[KEY_VARS[p]]);
  const ready = withKeys.filter((p) => !coolingDown(p));
  // Never an empty chain. If every provider is cooling down, hand them all back:
  // skipping a refusing provider must not send the turn to the stub any sooner.
  return ready.length ? ready : withKeys;
}

/* ------------------------------------------- a provider that said "no" -- */

/**
 * A provider that has just told us we are out of quota will keep saying it for a
 * while, and every turn that tries it anyway pays for the attempt. On 28 December
 * one intent spent 38 seconds and fell to the stub planner after burning a refused
 * provider first.
 *
 * This is the safe half of that fix. It cannot make a turn reach the stub sooner -
 * a chain that would be empty is handed back whole - and it cannot change an answer,
 * because a provider that is answering is never skipped.
 */
export const QUOTA_COOLDOWN_MS = 5 * 60 * 1000;
const coolingUntil = new Map();

export function quotaFailure(error) {
  const status = Number(error?.status);
  if (status === 429) return true;
  return /\b429\b|quota|rate.?limit|too many requests/i.test(String(error?.message ?? ''));
}

/** Remember that a provider refused on quota, so the next turns skip it. */
export function noteProviderFailure(provider, error) {
  if (!provider || !quotaFailure(error)) return false;
  coolingUntil.set(provider, Date.now() + QUOTA_COOLDOWN_MS);
  return true;
}

export function coolingDown(provider, nowMs = Date.now()) {
  const until = coolingUntil.get(provider);
  if (!until) return false;
  if (until <= nowMs) {
    coolingUntil.delete(provider);
    return false;
  }
  return true;
}

export function resetQuotaCooldowns() {
  coolingUntil.clear();
}

/**
 * What a model id looks like for each provider, so one provider's id is never
 * sent to another.
 */
const MODEL_SHAPE = {
  gemini: /^gemini/,
  groq: /\//,
  openrouter: /\//,
};

/**
 * The model id for a provider.
 *
 * LLM_MODEL sets the model for the configured provider only, and only when the
 * id could belong to that provider. Both halves matter: LLM_MODEL used to be read
 * for every provider, so LLM_MODEL=openai/gpt-oss-20b was sent to Gemini, which
 * answered 404; and it was still read for the configured provider when that
 * provider was Gemini, so setting LLM_PROVIDER=gemini called Gemini with a Groq
 * model name. A provider that needs its own model says so with
 * LLM_MODEL_<PROVIDER>.
 */
export function modelFor(provider) {
  const perProvider = process.env[`LLM_MODEL_${String(provider).toUpperCase()}`];
  if (perProvider) return perProvider;
  const configured = process.env.LLM_MODEL;
  // Only a positive mismatch is refused: an id that plainly belongs to a
  // different provider. An id that looks like nothing in particular is left
  // alone, so a test double or a proxy's own name still works.
  const belongsToAnother = configured
    ? Object.entries(MODEL_SHAPE).some(([other, shape]) => other !== provider && shape.test(configured))
    : false;
  const fits = configured && !belongsToAnother;
  if (provider === configuredProvider() && fits) return configured;
  return DEFAULTS[provider] || 'stub';
}

/** What LLM_PROVIDER asks for, whether or not it is usable. */
export function configuredProvider() {
  return (process.env.LLM_PROVIDER || 'stub').toLowerCase();
}

/**
 * The provider that will actually answer.
 *
 * A deployment that asks for a model provider but has no key for it used to
 * crash the chat route. Falling back to the stub planner keeps the app working
 * and makes the misconfiguration visible in /healthz instead of in a 500.
 */
export function providerName() {
  if (configuredProvider() === 'stub') return 'stub';
  return providerChain()[0] ?? 'stub';
}

/** What /healthz reports, so the deployed configuration is checkable from outside. */
export function providerStatus() {
  const configured = configuredProvider();
  const active = providerName();
  const status = {
    configured,
    active,
    model: modelName(),
    // The whole chain, in the order a turn will try it, ending in the stub.
    chain: [...providerChain(), 'stub'],
    chain_models: providerChain().map((p) => `${p}:${modelFor(p)}`),
  };
  if (active === 'stub' && configured !== 'stub') {
    status.reason = KEY_VARS[configured]
      ? `${KEY_VARS[configured]} is not set, so the stub planner answered`
      : `unknown LLM_PROVIDER "${configured}", so the stub planner answered`;
  }
  return status;
}

export function modelName() {
  return modelFor(providerName());
}

/** Rough cost table in USD per 1M tokens, used by the eval to report spend. */
const PRICES = {
  'gemini-2.0-flash': { in: 0.1, out: 0.4 },
  'llama-3.3-70b-versatile': { in: 0.59, out: 0.79 },
  'meta-llama/llama-3.3-70b-instruct': { in: 0.0, out: 0.0 },
  stub: { in: 0, out: 0 },
};

export function estimateCost(model, usage) {
  const p = PRICES[model] ?? { in: 0, out: 0 };
  return Number((((usage?.input ?? 0) / 1e6) * p.in + ((usage?.output ?? 0) / 1e6) * p.out).toFixed(6));
}

/* --------------------------------------------------------------- Gemini ---- */

/**
 * Gemini's function declarations take an OpenAPI subset, and reject keywords it
 * does not know - `additionalProperties` among them, which every one of our tool
 * schemas sets to false. It answered 400 and the turn fell past Gemini to the
 * stub until this was stripped.
 */
export function geminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'additionalProperties' || key === '$schema') continue;
    if (key === 'properties' && value && typeof value === 'object') {
      out.properties = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, geminiSchema(v)]));
      continue;
    }
    out[key] = key === 'items' || key === 'anyOf' || key === 'oneOf' || key === 'allOf' ? geminiSchema(value) : value;
  }
  return out;
}

/**
 * Build the Gemini conversation.
 *
 * A tool round has to be a model turn carrying the functionCall followed by a
 * user turn carrying the matching functionResponse. The first version sent the
 * assistant turn as empty text and the tool result as a plain string, so Gemini
 * was asked to continue a conversation where the call it was answering was not
 * there.
 */
export function geminiContents(messages) {
  const contents = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'assistant' && message.tool_calls?.length) {
      contents.push({
        role: 'model',
        // thoughtSignature comes back on the part and has to go out again on the
        // same part, or Gemini rejects the next request outright.
        parts: message.tool_calls.map((call) => {
          const part = { functionCall: { name: call.name, args: call.arguments ?? {} } };
          if (call.signature) part.thoughtSignature = call.signature;
          return part;
        }),
      });
      continue;
    }
    if (message.role === 'tool') {
      const part = { functionResponse: { name: message.name, response: { result: message.text ?? '' } } };
      const last = contents.at(-1);
      if (last?.role === 'user' && last.parts?.some((p) => p.functionResponse)) last.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
      continue;
    }
    const text = String(message.text ?? '');
    if (!text) continue;
    contents.push({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text }] });
  }
  return contents;
}

/** The Gemini request body. Exported so the shape can be tested without a key. */
export function geminiBody({ messages, tools, temperature, thinking = true }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.text).join('\n\n');
  return {
    contents: geminiContents(messages),
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    generationConfig: {
      temperature: temperature ?? 0.3,
      // A thinking budget put this prompt past 30 seconds on 3.8-flash, so it
      // is off here: the fallback provider is meant to answer, not to reason
      // while the user waits.
      ...(thinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    },
    tools: tools?.length
      ? [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: geminiSchema(t.parameters) })) }]
      : undefined,
  };
}

async function postGemini(body, { key, model, base, timeoutMs }) {
  const res = await fetch(`${base}/models/${model}:generateContent?key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    const error = new Error(`gemini ${res.status}: ${detail}`);
    error.status = res.status;
    error.detail = detail;
    throw error;
  }
  return res.json();
}

async function callGemini({ messages, tools, temperature }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY is not set');
  const model = modelFor('gemini');
  const base = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS || 30000);

  let json;
  try {
    json = await postGemini(geminiBody({ messages, tools, temperature, thinking: true }), { key, model, base, timeoutMs });
  } catch (err) {
    // A model that does not take thinkingConfig rejects it by name. That is not a
    // reason to lose the turn, so ask again without it.
    if (err.status === 400 && /thinking/i.test(err.detail ?? '')) {
      json = await postGemini(geminiBody({ messages, tools, temperature, thinking: false }), { key, model, base, timeoutMs });
    } else {
      throw err;
    }
  }

  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const tool_calls = parts
    .filter((p) => p.functionCall)
    .map((p, i) => ({
      id: `call_${i}`,
      name: p.functionCall.name,
      arguments: p.functionCall.args ?? {},
      // Kept so the next step can send the call back the way Gemini expects it.
      ...(p.thoughtSignature ? { signature: p.thoughtSignature } : {}),
    }));
  const text = parts.filter((p) => p.text).map((p) => p.text).join('');
  const usage = { input: json.usageMetadata?.promptTokenCount ?? 0, output: json.usageMetadata?.candidatesTokenCount ?? 0 };
  return { text, tool_calls, usage };
}

/* ------------------------------------------------------- OpenAI-compatible - */

async function callOpenAiCompatible({ messages, tools, temperature }, { baseUrl, key, model }) {
  if (!key) throw new Error(`API key for ${baseUrl} is not set`);
  const body = {
    model,
    temperature: temperature ?? 0.3,
    messages: messages.map((m) =>
      m.role === 'tool'
        ? { role: 'tool', tool_call_id: m.tool_call_id, content: m.text }
        : m.role === 'assistant' && m.tool_calls
          ? { role: 'assistant', content: m.text || null, tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) }
          : { role: m.role, content: m.text },
    ),
    tools: tools?.length
      ? tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
      : undefined,
  };
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS || 30000)),
  });
  if (!res.ok) throw new Error(`${baseUrl} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  const choice = json.choices?.[0]?.message ?? {};
  const tool_calls = (choice.tool_calls ?? []).map((c) => ({
    id: c.id,
    name: c.function?.name,
    arguments: safeJson(c.function?.arguments),
  }));
  return {
    text: choice.content ?? '',
    tool_calls,
    usage: { input: json.usage?.prompt_tokens ?? 0, output: json.usage?.completion_tokens ?? 0 },
  };
}

function safeJson(value) {
  if (value == null) return {};
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

/** Base URL for the OpenAI-compatible providers. Overridable so a proxy or a
 * local stand-in can be pointed at without editing code (and so the model path
 * can be tested without a real key). */
function baseUrlFor(provider) {
  if (process.env.LLM_BASE_URL) return process.env.LLM_BASE_URL;
  if (provider === 'groq') return 'https://api.groq.com/openai/v1';
  return 'https://openrouter.ai/api/v1';
}

export async function callModel(payload, explicitProvider = null) {
  const provider = explicitProvider ?? providerName();
  if (provider === 'gemini') return callGemini(payload);
  if (provider === 'groq') return callOpenAiCompatible(payload, { baseUrl: baseUrlFor('groq'), key: process.env.GROQ_API_KEY, model: modelFor('groq') });
  if (provider === 'openrouter') return callOpenAiCompatible(payload, { baseUrl: baseUrlFor('openrouter'), key: process.env.OPENROUTER_API_KEY, model: modelFor('openrouter') });
  throw new Error(`Unknown LLM_PROVIDER "${provider}". Use stub, gemini, groq or openrouter.`);
}