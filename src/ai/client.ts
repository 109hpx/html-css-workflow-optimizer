import * as vscode from 'vscode';
import { AiProvider, PROVIDER_LABELS, errorMessage, maskProviderText } from '../config';
import { KeyedProvider, ProviderConfig, providerConfig, providerForKey } from './credentials';
import { SseParser, Watchdog } from './sse';

/**
 * `fix` names the command that resolves the problem. `reason` marks failures Fallback mode skips past:
 * "limit" (usage limit reached) and "unavailable" (no key, or the provider is not signed in).
 */
export class AiError extends Error {
  constructor(
    message: string,
    readonly fix?: 'setApiKey' | 'selectModel',
    readonly reason?: 'limit' | 'unavailable',
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface AiRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  /** Called as the answer streams in, with the number of characters received so far. */
  onText?: (chars: number) => void;
}

interface ProviderDefaults {
  endpoint: string;
  model: string;
  needsKey: boolean;
}

// Answers are streamed, so only silence ends a request: a model may think for minutes before its first
// piece, and a long page keeps arriving well past a minute.
const FIRST_DATA_TIMEOUT_MS = 180_000;
const IDLE_TIMEOUT_MS = 60_000;

const DEFAULTS: Record<KeyedProvider, ProviderDefaults> = {
  'gemini-3.5-flash': { endpoint: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-flash-latest', needsKey: true },
  groq: { endpoint: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b', needsKey: true },
  local: { endpoint: 'http://localhost:11434/v1/chat/completions', model: 'llama3.2', needsKey: false },
};

const SET_KEY_HINT = 'Run "Workflow Optimizer: Set API Key".';
const LIMIT_TEXT = /RESOURCE_EXHAUSTED|quota|rate.?limit|limit (?:reached|exceeded)|exceeded your|too many requests/i;
/** The provider is overloaded or briefly down ("This model is currently experiencing high demand"): worth another try. */
const BUSY_STATUS = new Set([500, 502, 503, 504, 529]);
const BUSY_TEXT = /overloaded|high demand|temporarily unavailable|service unavailable|try again later/i;
/** Pauses before the second and third try of a request the provider was too busy to answer. */
export const busyRetry = { delaysMs: [1500, 4000] };

/** Waits, or stops early with the abort of the request. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = (): void => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const endpointOf = (c: ProviderConfig, d: ProviderDefaults): string => c.endpoint || d.endpoint;

/** Share of its rate limit (in %) a provider reported in its last answer, until that window resets. */
const usage = new Map<AiProvider, { percent: number; until: number }>();

export function reportedUsage(provider: AiProvider): number | undefined {
  const u = usage.get(provider);
  return u && u.until > Date.now() ? u.percent : undefined;
}

/** "2m59.56s", "7.66s", "250ms" → milliseconds. */
function parseDuration(text: string | null): number {
  const units: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
  let ms = 0;
  for (const [, n, unit] of (text ?? '').matchAll(/([\d.]+)(ms|h|m|s)/g)) ms += parseFloat(n) * units[unit];
  return ms;
}

/** Reads the x-ratelimit-* headers GQ (and some OpenAI-compatible servers) send with every answer. */
function recordUsage(provider: AiProvider, headers: Headers): void {
  let percent = -1;
  let resetMs = 0;
  for (const kind of ['requests', 'tokens']) {
    const limit = Number(headers.get(`x-ratelimit-limit-${kind}`));
    const remaining = headers.get(`x-ratelimit-remaining-${kind}`);
    if (!(limit > 0) || remaining === null || !Number.isFinite(Number(remaining))) continue;
    const used = (1 - Number(remaining) / limit) * 100;
    if (used > percent) {
      percent = used;
      resetMs = parseDuration(headers.get(`x-ratelimit-reset-${kind}`));
    }
  }
  if (percent >= 0) usage.set(provider, { percent: Math.round(percent), until: Date.now() + (resetMs || 60_000) });
}

/** Validates that a usable key is configured for the provider before any request is sent. */
function assertKey(c: ProviderConfig, d: ProviderDefaults): void {
  const label = PROVIDER_LABELS[c.provider];
  if (d.needsKey && !c.apiKey) throw new AiError(`No API key stored for ${label}. ${SET_KEY_HINT}`, 'setApiKey', 'unavailable');
  const owner = providerForKey(c.apiKey);
  if (owner && owner !== c.provider && c.provider !== 'local') {
    throw new AiError(`The ${label} API key looks like a ${PROVIDER_LABELS[owner]} key. ${SET_KEY_HINT}`, 'setApiKey', 'unavailable');
  }
}

/** Milliseconds until a rate limit lifts, from the Retry-After header or the error body ("retryDelay": "37s"). */
function retryAfter(headers: Headers | undefined, data: any): number | undefined {
  const header = Number(headers?.get('retry-after'));
  if (header > 0) return header * 1000;
  const delay = (data?.error?.details ?? []).map((d: any) => d?.retryDelay).find((v: unknown) => typeof v === 'string');
  const seconds = delay ? parseFloat(delay) : NaN;
  return seconds > 0 ? seconds * 1000 : undefined;
}

function httpError(provider: AiProvider, status: number, raw: string, data: any, headers?: Headers): AiError {
  const label = PROVIDER_LABELS[provider];
  const detail = data?.error?.message ?? data?.error ?? raw;
  const text = maskProviderText(String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 300), label);
  if (status === 429 || LIMIT_TEXT.test(text)) {
    return new AiError(`${label} reached its usage limit (HTTP ${status}): ${text}`, undefined, 'limit', retryAfter(headers, data));
  }
  if (BUSY_STATUS.has(status) || BUSY_TEXT.test(text)) {
    // Not the model's fault: no "Select Model" here, and Fallback mode goes on to the next provider.
    return new AiError(`${label} is overloaded or briefly unavailable (HTTP ${status}): ${text}${/try again/i.test(text) ? '' : ' Try again in a moment.'}`, undefined, 'unavailable');
  }
  if (status === 413 || /request too large|context.?length|maximum context|too many tokens|reduce (?:the length|your message)/i.test(text)) {
    return new AiError(`${label} rejected the request as too large (HTTP ${status}). Lower Context Limit in the settings or attach fewer files.`, undefined, 'unavailable');
  }
  if (status === 401 || status === 403 || /api.?key/i.test(text)) {
    return new AiError(`HTTP ${status}: ${text} The ${label} key may be revoked or belong to another provider. ${SET_KEY_HINT}`, 'setApiKey');
  }
  if (status === 404 || /model|decommission/i.test(text)) {
    return new AiError(`HTTP ${status}: ${text} Run "Workflow Optimizer: Select Model" to pick an available ${label} model.`, 'selectModel');
  }
  return new AiError(`${label} answered HTTP ${status}: ${text}`);
}

/** True when the provider can be called without asking the user for configuration first. */
export function providerReady(c: ProviderConfig): boolean {
  return c.provider === 'copilot' || !DEFAULTS[c.provider].needsKey || c.apiKey !== '';
}

/** Removes a single wrapping markdown fence if the model added one despite instructions. */
export function stripFences(text: string): string {
  const m = /^\s*```[\w+#.-]*[^\S\r\n]*\r?\n([\s\S]*?)\r?\n?```\s*$/.exec(text);
  return m ? m[1] : text;
}

const parseJson = (raw: string): any => {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return undefined;
  }
};

/**
 * Posts a request and passes each piece of the answer to `onData`: the events of a server-sent event stream,
 * or the whole JSON answer of a server that does not stream. Every piece that arrives feeds the watchdog.
 */
async function postStream(
  c: ProviderConfig,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  watchdog: Watchdog,
  onData: (data: any) => void,
): Promise<void> {
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
    watchdog.kick();
    if (res.ok || !BUSY_STATUS.has(res.status) || attempt >= busyRetry.delaysMs.length) break;
    // Busy: nothing has been received yet, so the same request can simply be sent again.
    await res.body?.cancel().catch(() => undefined);
    await pause(busyRetry.delaysMs[attempt], signal);
    watchdog.kick();
  }
  if (!res.ok) {
    const raw = await res.text();
    throw httpError(c.provider, res.status, raw, parseJson(raw), res.headers);
  }
  recordUsage(c.provider, res.headers);
  const deliver = (raw: string, data: any): void => {
    if (data?.error) throw httpError(c.provider, Number(data.error.code) || res.status, raw, data, res.headers);
    onData(data);
  };
  if (!res.body || !/text\/event-stream/i.test(res.headers.get('content-type') ?? '')) {
    const raw = await res.text();
    const data = parseJson(raw);
    if (data === undefined) throw new AiError(`${PROVIDER_LABELS[c.provider]} returned a non-JSON response.`);
    deliver(raw, data);
    return;
  }
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (!done) watchdog.kick();
      const events = done ? [...parser.push(decoder.decode()), ...parser.end()] : parser.push(decoder.decode(value, { stream: true }));
      for (const raw of events) {
        if (raw.trim() === '[DONE]') return;
        const data = parseJson(raw);
        if (data !== undefined) deliver(raw, data);
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

async function callGemini(c: ProviderConfig, d: ProviderDefaults, req: AiRequest, signal: AbortSignal, watchdog: Watchdog): Promise<string> {
  const url = `${endpointOf(c, d).replace(/\/+$/, '')}/models/${encodeURIComponent(c.model || d.model)}:streamGenerateContent?alt=sse`;
  let text = '';
  let finish: string | undefined;
  let blocked: string | undefined;
  await postStream(c, url, { 'x-goog-api-key': c.apiKey }, {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: 'user', parts: [{ text: req.user }] }],
    generationConfig: { temperature: req.temperature ?? 0.2 },
  }, signal, watchdog, data => {
    blocked ??= data?.promptFeedback?.blockReason;
    const candidate = data?.candidates?.[0];
    finish = candidate?.finishReason ?? finish;
    const parts: { text?: string; thought?: boolean }[] = candidate?.content?.parts ?? [];
    const piece = parts.filter(p => !p.thought).map(p => p.text ?? '').join('');
    if (piece) {
      text += piece;
      req.onText?.(text.length);
    }
  });
  if (!text.trim() && (blocked || (finish && finish !== 'STOP'))) {
    const label = PROVIDER_LABELS[c.provider];
    const why = blocked ? `the request was blocked (${blocked})` : `it stopped with "${finish}"`;
    const hint = finish === 'MAX_TOKENS' ? ' Select less code or lower Context Limit in the settings.' : '';
    throw new AiError(`${label} returned no answer: ${why}.${hint}`);
  }
  return text;
}

async function callOpenAiCompatible(c: ProviderConfig, d: ProviderDefaults, req: AiRequest, signal: AbortSignal, watchdog: Watchdog): Promise<string> {
  const headers: Record<string, string> = c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {};
  const model = c.model || d.model;
  // Reasoning models spend tokens thinking before answering: keep effort low and leave room for the answer.
  const reasoning = /gpt-oss|qwen3|deepseek-r1|reason/i.test(model);
  const maxTokens = req.maxTokens && reasoning ? Math.max(req.maxTokens, 1024) : req.maxTokens;
  let text = '';
  await postStream(c, endpointOf(c, d), headers, {
    model,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.user },
    ],
    temperature: req.temperature ?? 0.2,
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
    ...(reasoning && c.provider === 'groq' && /gpt-oss/i.test(model) ? { reasoning_effort: 'low' } : {}),
    stream: true,
  }, signal, watchdog, data => {
    // Streamed pieces carry delta.content; a server that ignores "stream" answers with message.content.
    const choice = data?.choices?.[0];
    const piece = choice?.delta?.content ?? choice?.message?.content;
    if (typeof piece === 'string' && piece) {
      text += piece;
      req.onText?.(text.length);
    }
  });
  // Some local servers inline the reasoning as <think>…</think>; never insert it into code.
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
}

async function getJson(c: ProviderConfig, url: string, headers: Record<string, string>, token: vscode.CancellationToken): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  const onCancel = token.onCancellationRequested(() => controller.abort());
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    const raw = await res.text();
    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      data = undefined;
    }
    if (!res.ok) throw httpError(c.provider, res.status, raw, data, res.headers);
    if (data === undefined) throw new AiError(`${PROVIDER_LABELS[c.provider]} returned a non-JSON response.`);
    return data;
  } catch (err) {
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    if (err instanceof AiError) throw err;
    throw new AiError(`Could not list ${PROVIDER_LABELS[c.provider]} models: ${maskProviderText(errorMessage(err), PROVIDER_LABELS[c.provider])}`);
  } finally {
    clearTimeout(timer);
    onCancel.dispose();
  }
}

const copilotModels = (family?: string): Thenable<vscode.LanguageModelChat[]> =>
  vscode.lm.selectChatModels({ vendor: 'copilot', ...(family ? { family } : {}) });

/** True when COP is signed in and offers at least one model to extensions. */
export async function copilotAvailable(): Promise<boolean> {
  try {
    return (await copilotModels()).length > 0;
  } catch {
    return false;
  }
}

/** Model ids a provider currently offers. */
export async function listModels(token: vscode.CancellationToken, provider: AiProvider): Promise<string[]> {
  const c = await providerConfig(provider);
  if (provider === 'copilot') return [...new Set((await copilotModels()).map(m => m.family))].sort();
  const d = DEFAULTS[provider];
  assertKey(c, d);
  if (provider === 'gemini-3.5-flash') {
    const data = await getJson(c, `${endpointOf(c, d).replace(/\/+$/, '')}/models?pageSize=1000`, { 'x-goog-api-key': c.apiKey }, token);
    return (data?.models ?? [])
      .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m: any) => String(m.name).replace(/^models\//, ''))
      .sort();
  }
  const base = endpointOf(c, d).replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, '');
  const data = await getJson(c, `${base}/models`, c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}, token);
  return (data?.data ?? [])
    .filter((m: any) => m.active !== false && !/whisper|tts|orpheus|guard|embed/i.test(String(m.id)))
    .map((m: any) => String(m.id))
    .sort();
}

export const defaultModel = (provider: AiProvider): string => (provider === 'copilot' ? 'auto' : DEFAULTS[provider].model);

async function callCopilot(c: ProviderConfig, req: AiRequest, token: vscode.CancellationToken): Promise<string> {
  const [model] = await copilotModels(c.model || undefined);
  if (!model) throw new AiError('COP is not available in VS Code. Sign in to COP and try again.', undefined, 'unavailable');
  const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(`${req.system}\n\n${req.user}`)], {}, token);
  let out = '';
  for await (const chunk of response.text) {
    out += chunk;
    req.onText?.(out.length);
  }
  return out;
}

/** Sends one prompt to one provider. Throws CancellationError or AiError. */
export async function complete(req: AiRequest, token: vscode.CancellationToken, provider: AiProvider): Promise<string> {
  const c = await providerConfig(provider);
  const label = PROVIDER_LABELS[provider];
  if (provider === 'copilot') {
    try {
      return stripFences(await callCopilot(c, req, token));
    } catch (err) {
      if (token.isCancellationRequested) throw new vscode.CancellationError();
      if (err instanceof AiError) throw err;
      const text = maskProviderText(errorMessage(err), label);
      if (/token limit|too large|context.?length|too many tokens/i.test(text)) {
        throw new AiError(`${label} rejected the request as too large. Lower Context Limit in the settings or attach fewer files.`, undefined, 'unavailable');
      }
      if (LIMIT_TEXT.test(text)) throw new AiError(`${label} reached its usage limit: ${text}`, undefined, 'limit');
      if ((err as { code?: string }).code === 'NoPermissions') {
        throw new AiError(`${label} access was not allowed for this extension: ${text}`, undefined, 'unavailable');
      }
      throw new AiError(`${label}: ${text}`);
    }
  }

  const d = DEFAULTS[provider];
  assertKey(c, d);
  const controller = new AbortController();
  const watchdog = new Watchdog(() => controller.abort(), FIRST_DATA_TIMEOUT_MS, IDLE_TIMEOUT_MS);
  const onCancel = token.onCancellationRequested(() => controller.abort());
  try {
    const call = provider === 'gemini-3.5-flash' ? callGemini : callOpenAiCompatible;
    return stripFences(await call(c, d, req, controller.signal, watchdog));
  } catch (err) {
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    if (watchdog.expired === 'first') {
      throw new AiError(`${label} did not start answering within ${FIRST_DATA_TIMEOUT_MS / 60_000} minutes. Try again, or pick a faster model with "Workflow Optimizer: Select Model".`, 'selectModel');
    }
    if (watchdog.expired === 'idle') throw new AiError(`${label} stopped answering: nothing arrived for ${IDLE_TIMEOUT_MS / 1000}s.`);
    if (err instanceof AiError) throw err;
    throw new AiError(`Could not reach ${label}: ${maskProviderText(errorMessage(err), label)}`);
  } finally {
    watchdog.stop();
    onCancel.dispose();
  }
}
