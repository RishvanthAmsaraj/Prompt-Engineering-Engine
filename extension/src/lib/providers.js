/**
 * LLM provider client.
 *
 * Runs in the background service worker only. The API key lives in
 * `chrome.storage.local` and is read here; a content script never sees it. This
 * is the whole reason the architecture has a service worker rather than calling
 * the provider straight from the page.
 *
 * Providers are a table, so adding one is a new entry plus a request shaper.
 * Nothing above this layer branches on provider name.
 */

/**
 * @typedef {Object} ProviderDef
 * @property {string} id
 * @property {string} label
 * @property {string} defaultModel
 * @property {string} endpoint
 * @property {string} keyHint        placeholder for the options field
 * @property {(key: string, model: string, req: object) => {url: string, headers: object, body: object}} shape
 * @property {(json: any) => string} extract
 */

/** OpenAI-compatible chat completions, used by OpenAI, MiniMax, and local servers. */
function openaiShape(endpoint) {
  return (key, model, req) => ({
    url: endpoint,
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: {
      model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      temperature: req.temperature,
      max_tokens: req.maxOutputTokens,
    },
  });
}

function openaiExtract(json) {
  return json?.choices?.[0]?.message?.content ?? '';
}

/** Anthropic Messages API. */
function anthropicShape(key, model, req) {
  return {
    url: 'https://api.anthropic.com/v1/messages',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: {
      model,
      max_tokens: req.maxOutputTokens,
      temperature: req.temperature,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
    },
  };
}

function anthropicExtract(json) {
  const parts = json?.content || [];
  return parts.filter((p) => p.type === 'text').map((p) => p.text).join('');
}

/** Google Gemini generateContent. */
function geminiShape(key, model, req) {
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig: { temperature: req.temperature, maxOutputTokens: req.maxOutputTokens },
    },
  };
}

function geminiExtract(json) {
  const parts = json?.candidates?.[0]?.content?.parts || [];
  return parts.map((p) => p.text || '').join('');
}

/** @type {Record<string, ProviderDef>} */
export const PROVIDERS = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-sonnet-4-5',
    endpoint: 'https://api.anthropic.com/v1/messages',
    keyHint: 'sk-ant-...',
    shape: anthropicShape,
    extract: anthropicExtract,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    keyHint: 'sk-...',
    shape: openaiShape('https://api.openai.com/v1/chat/completions'),
    extract: openaiExtract,
  },
  minimax: {
    id: 'minimax',
    label: 'MiniMax',
    // Deliberately the fast model, not M4. Prompt compilation is mechanical
    // structuring, and M4 reasons internally for long enough to exhaust its
    // output budget and return empty content (finish_reason "length",
    // reasoning_content populated). M3.1-Flash returns structured output in
    // about 10 seconds.
    defaultModel: 'MiniMax-M3.1-Flash',
    endpoint: 'https://api.minimax.io/v1/chat/completions',
    keyHint: 'MiniMax API key',
    shape: openaiShape('https://api.minimax.io/v1/chat/completions'),
    extract: openaiExtract,
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-2.5-flash',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta',
    keyHint: 'AIza...',
    shape: geminiShape,
    extract: geminiExtract,
  },
  local: {
    id: 'local',
    label: 'Local (Ollama / LM Studio)',
    defaultModel: 'llama3.1',
    // No key needed. The endpoint is user-configurable in options.
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
    keyHint: 'leave blank for a local server',
    shape: openaiShape('http://127.0.0.1:11434/v1/chat/completions'),
    extract: openaiExtract,
  },
};

export const PROVIDER_ORDER = ['anthropic', 'openai', 'minimax', 'gemini', 'local'];

/** @param {string} id */
export function getProvider(id) {
  return PROVIDERS[id] || PROVIDERS.anthropic;
}

/** Thrown for a failed call, with a message fit to show the user. */
export class ProviderError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.retryable = retryable;
  }
}

/**
 * Call a provider and return the raw completion text.
 *
 * @param {object} opts
 * @param {string} opts.providerId
 * @param {string} opts.apiKey
 * @param {string} [opts.model]
 * @param {string} [opts.endpointOverride]  for `local`
 * @param {object} opts.request             from buildCompileRequest
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<string>}
 */
export async function callProvider({
  providerId,
  apiKey,
  model,
  endpointOverride,
  request,
  // Reasoning models think before they answer; 45s cut them off mid-thought.
  timeoutMs = 90000,
  retried = false,
}) {
  const provider = getProvider(providerId);
  const useModel = model || provider.defaultModel;

  let shaped;
  if (providerId === 'local' && endpointOverride) {
    shaped = openaiShape(endpointOverride)(apiKey, useModel, request);
  } else {
    shaped = provider.shape(apiKey, useModel, request);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    res = await fetch(shaped.url, {
      method: 'POST',
      headers: shaped.headers,
      body: JSON.stringify(shaped.body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') {
      throw new ProviderError('The model did not respond in time.', { retryable: true });
    }
    // A local server that is not running lands here, and the raw fetch error
    // ("Failed to fetch") is useless to a user. Say what actually happened.
    if (providerId === 'local') {
      throw new ProviderError(
        'Could not reach the local model server. Is Ollama or LM Studio running?',
        { retryable: true }
      );
    }
    throw new ProviderError(`Network error: ${err?.message || err}`, { retryable: true });
  }
  clearTimeout(timer);

  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* body already consumed or unreadable */
    }
    const retryable = res.status === 429 || res.status >= 500;
    const hint =
      res.status === 401 || res.status === 403
        ? ' Check the API key in PromptForge options.'
        : res.status === 429
          ? ' Rate limited; try again in a moment.'
          : '';
    throw new ProviderError(`${provider.label} returned ${res.status}.${hint} ${detail}`.trim(), {
      status: res.status,
      retryable,
    });
  }

  let json;
  try {
    json = await res.json();
  } catch {
    throw new ProviderError(`${provider.label} returned a response that was not JSON.`);
  }

  const text = provider.extract(json);
  if (text.trim()) return text.trim();

  // An empty completion with reasoning_content means a reasoning model spent
  // the whole budget thinking. Observed on MiniMax-M4: finish_reason "length",
  // content "", reasoning_content populated. Retry once with a much larger
  // budget rather than reporting a failure the user cannot act on.
  const reasoned = json?.choices?.[0]?.message?.reasoning_content;
  if (reasoned && !retried) {
    const bigger = { ...request, maxOutputTokens: Math.min((request.maxOutputTokens || 1000) * 4, 8000) };
    return callProvider({ ...arguments[0], request: bigger, retried: true });
  }

  throw new ProviderError(
    reasoned
      ? `${provider.label} ran out of room while reasoning. Try a shorter input or speed mode.`
      : `${provider.label} returned an empty completion.`
  );
}
