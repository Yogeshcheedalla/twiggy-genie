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
  gemini: 'gemini-2.0-flash',
  groq: 'llama-3.3-70b-versatile',
  openrouter: 'meta-llama/llama-3.3-70b-instruct',
};

export function providerName() {
  return (process.env.LLM_PROVIDER || 'stub').toLowerCase();
}

export function modelName() {
  const p = providerName();
  return process.env.LLM_MODEL || DEFAULTS[p] || 'stub';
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

async function callGemini({ messages, tools, temperature }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY is not set');
  const model = modelName();
  const system = messages.filter((m) => m.role === 'system').map((m) => m.text).join('\n\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : m.role === 'tool' ? 'user' : 'user',
      parts: m.role === 'tool' ? [{ text: `TOOL RESULT (${m.name}): ${m.text}` }] : [{ text: m.text }],
    }));
  const body = {
    contents,
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    generationConfig: { temperature: temperature ?? 0.3 },
    tools: tools?.length
      ? [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }]
      : undefined,
  };
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`gemini ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const tool_calls = parts
    .filter((p) => p.functionCall)
    .map((p, i) => ({ id: `call_${i}`, name: p.functionCall.name, arguments: p.functionCall.args ?? {} }));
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

export async function callModel(payload) {
  const provider = providerName();
  if (provider === 'gemini') return callGemini(payload);
  if (provider === 'groq') return callOpenAiCompatible(payload, { baseUrl: 'https://api.groq.com/openai/v1', key: process.env.GROQ_API_KEY, model: modelName() });
  if (provider === 'openrouter') return callOpenAiCompatible(payload, { baseUrl: 'https://openrouter.ai/api/v1', key: process.env.OPENROUTER_API_KEY, model: modelName() });
  throw new Error(`Unknown LLM_PROVIDER "${provider}". Use stub, gemini, groq or openrouter.`);
}
