import Anthropic from '@anthropic-ai/sdk';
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
    /** The provider was overloaded or did not respond in time: another model may still answer. */
    readonly busy = false,
  ) {
    super(message);
  }
}

export interface AiRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  /** Called as the answer streams in, with the number of characters and the whole text received so far. */
  onText?: (chars: number, text: string) => void;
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
  // The SDK picks the address: ANTHROPIC_BASE_URL when it is set, otherwise https://api.anthropic.com.
  claude: { endpoint: '', model: 'claude-opus-5-5', needsKey: true },
  local: { endpoint: 'http://localhost:11434/v1/chat/completions', model: 'llama3.2', needsKey: false },
};

const SET_KEY_HINT = 'Run "Workflow Optimizer: Set API Key".';
const LIMIT_TEXT = /RESOURCE_EXHAUSTED|quota|rate.?limit|limit (?:reached|exceeded)|exceeded your|too many requests|usage limits|credit balance/i;
/** The provider is overloaded or briefly down ("This model is currently experiencing high demand"): worth another try. */
const BUSY_STATUS = new Set([500, 502, 503, 504, 529]);
const BUSY_TEXT = /overloaded|high demand|temporarily unavailable|service unavailable|try again later/i;
/** Pauses before the second and third try of a request the provider was too busy to answer. */
export const busyRetry = { delaysMs: [1500, 4000] };

/**
 * GEM: how long the chosen model may take to start its answer before its Lite model is asked instead (an
 * overloaded model can take minutes to say it is busy), and how long a busy or limited model is skipped.
 */
export const geminiTimings = { responseMs: 12_000, skipBusyMs: 300_000 };
/** GEM's lightest model: it starts answering within a second or two. */
export const GEMINI_LITE = 'gemini-flash-lite-latest';
/** Gemini 3 and later, and the "-latest" names that point to them: thinking is set by level, sampling settings are ignored. */
const GEMINI_3 = /^gemini-(?:[3-9]|\d{2,}|flash-latest|flash-lite-latest|pro-latest)/i;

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

/** Milliseconds until an RFC 3339 time ("2026-12-15T10:00:30Z"); 0 when it is missing or past. */
const untilTime = (text: string | null): number => Math.max(0, (Date.parse(text ?? '') || 0) - Date.now());

/**
 * Reads the rate limit headers sent with every answer: x-ratelimit-* from GQ (and some OpenAI-compatible
 * servers), anthropic-ratelimit-* from CLD.
 */
function recordUsage(provider: AiProvider, headers: Headers): void {
  let percent = -1;
  let resetMs = 0;
  const limits = [
    ...['requests', 'tokens'].map(kind => ({
      limit: `x-ratelimit-limit-${kind}`, remaining: `x-ratelimit-remaining-${kind}`, reset: () => parseDuration(headers.get(`x-ratelimit-reset-${kind}`)),
    })),
    ...['requests', 'tokens', 'input-tokens', 'output-tokens'].map(kind => ({
      limit: `anthropic-ratelimit-${kind}-limit`, remaining: `anthropic-ratelimit-${kind}-remaining`, reset: () => untilTime(headers.get(`anthropic-ratelimit-${kind}-reset`)),
    })),
  ];
  for (const names of limits) {
    const limit = Number(headers.get(names.limit));
    const remaining = headers.get(names.remaining);
    if (!(limit > 0) || remaining === null || !Number.isFinite(Number(remaining))) continue;
    const used = (1 - Number(remaining) / limit) * 100;
    if (used > percent) {
      percent = used;
      resetMs = names.reset();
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
    return new AiError(`${label} is overloaded or briefly unavailable (HTTP ${status}): ${text}${/try again/i.test(text) ? '' : ' Try again in a moment.'}`, undefined, 'unavailable', undefined, true);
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

interface StreamOptions {
  /** Pauses before each new try of a busy request; default busyRetry.delaysMs. */
  busyDelaysMs?: readonly number[];
  /** Time allowed until the answer starts (its first data, not only the headers); after it the try ends as busy. */
  responseMs?: number;
}

/**
 * Posts a request and passes each piece of the answer to `onData`: the events of a server-sent event stream,
 * or the whole JSON answer of a server that does not stream. Every piece that arrives feeds the watchdog.
 * A busy status is tried again after each pause of `busyDelaysMs`; so is, once, a server that has not started
 * its answer within `responseMs` (no headers yet, or headers and then silence).
 */
async function postStream(
  c: ProviderConfig,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  watchdog: Watchdog,
  onData: (data: any) => void,
  options: StreamOptions = {},
): Promise<void> {
  const delays = options.busyDelaysMs ?? busyRetry.delaysMs;
  const init: RequestInit = { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
  let stalled = false;
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= delays.length;
    const outcome = await postOnce(c, url, init, signal, watchdog, onData, options.responseMs, last, last || stalled);
    if (outcome === 'done') return;
    if (outcome === 'stalled') stalled = true;
    // Nothing has been received yet, so the same request can simply be sent again.
    await pause(delays[attempt], signal);
    watchdog.kick();
  }
}

/**
 * One try of postStream(). Returns 'busy' (an overloaded status) or 'stalled' (no answer within `responseMs`)
 * when nothing was received and it may be tried again; when it may not (`lastBusy`, `lastStall`), they are
 * thrown as errors.
 */
async function postOnce(
  c: ProviderConfig,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  watchdog: Watchdog,
  onData: (data: any) => void,
  responseMs: number | undefined,
  lastBusy: boolean,
  lastStall: boolean,
): Promise<'done' | 'busy' | 'stalled'> {
  const attempt = new AbortController();
  const stop = (): void => attempt.abort(signal.reason);
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  let slow = false;
  let delivered = false;
  let timer = responseMs
    ? setTimeout(() => {
        slow = true;
        attempt.abort();
      }, responseMs)
    : undefined;
  const started = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  try {
    const res = await fetch(url, { ...init, signal: attempt.signal });
    watchdog.kick();
    if (!res.ok) {
      started();
      if (BUSY_STATUS.has(res.status) && !lastBusy) {
        await res.body?.cancel().catch(() => undefined);
        return 'busy';
      }
      const raw = await res.text();
      throw httpError(c.provider, res.status, raw, parseJson(raw), res.headers);
    }
    recordUsage(c.provider, res.headers);
    const deliver = (raw: string, data: any): void => {
      if (data?.error) throw httpError(c.provider, Number(data.error.code) || res.status, raw, data, res.headers);
      started();
      delivered = true;
      onData(data);
    };
    if (!res.body || !/text\/event-stream/i.test(res.headers.get('content-type') ?? '')) {
      const raw = await res.text();
      const data = parseJson(raw);
      if (data === undefined) throw new AiError(`${PROVIDER_LABELS[c.provider]} returned a non-JSON response.`);
      deliver(raw, data);
      return 'done';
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
          if (raw.trim() === '[DONE]') return 'done';
          const data = parseJson(raw);
          if (data !== undefined) deliver(raw, data);
        }
        if (done) return 'done';
      }
    } finally {
      reader.releaseLock();
    }
  } catch (err) {
    if (slow && !delivered && !signal.aborted) {
      if (!lastStall) return 'stalled';
      throw new AiError(`${PROVIDER_LABELS[c.provider]} did not start answering within ${responseMs! / 1000}s; it is probably overloaded.`, undefined, 'unavailable', undefined, true);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/** GEM models that refused a thinking setting; they are asked without one. */
const noThinking = new Set<string>();
/** GEM models that said they were overloaded, until when they are skipped. */
const busyUntil = new Map<string, number>();

/** Generation settings: little thinking for a fast answer on Gemini 3 and later, the temperature on older models. */
function geminiConfig(model: string, req: AiRequest): Record<string, unknown> {
  if (!GEMINI_3.test(model)) return { temperature: req.temperature ?? 0.2 };
  // Flash-Lite already thinks as little as possible; the other models think at "medium" unless told otherwise.
  return /lite/i.test(model) || noThinking.has(model) ? {} : { thinkingConfig: { thinkingLevel: 'low' } };
}

/**
 * Asks the chosen GEM model and, when it is overloaded, slow to start (it can take minutes just to say it is
 * busy) or at its usage limit, its Lite model at once (with its own limit) instead of waiting for the same model.
 */
async function callGemini(c: ProviderConfig, d: ProviderDefaults, req: AiRequest, signal: AbortSignal, watchdog: Watchdog): Promise<string> {
  const chosen = c.model || d.model;
  const lite = !/lite/i.test(chosen) && GEMINI_3.test(chosen) ? GEMINI_LITE : undefined;
  const askLite = async (): Promise<string> => {
    const text = await askGemini(c, d, req, lite!, signal, watchdog, { responseMs: geminiTimings.responseMs });
    vscode.window.setStatusBarMessage(`${PROVIDER_LABELS[c.provider]}: the chosen model is overloaded or at its usage limit, so its Lite model answered.`, 8000);
    return text;
  };
  if (lite && (busyUntil.get(chosen) ?? 0) > Date.now()) return askLite();
  try {
    return await askGemini(c, d, req, chosen, signal, watchdog, lite ? { busyDelaysMs: [], responseMs: geminiTimings.responseMs } : {});
  } catch (err) {
    if (!lite || signal.aborted || !(err instanceof AiError && (err.busy || err.reason === 'limit'))) throw err;
    busyUntil.set(chosen, Date.now() + Math.max(geminiTimings.skipBusyMs, err.retryAfterMs ?? 0));
    return askLite();
  }
}

async function askGemini(
  c: ProviderConfig,
  d: ProviderDefaults,
  req: AiRequest,
  model: string,
  signal: AbortSignal,
  watchdog: Watchdog,
  options: StreamOptions,
): Promise<string> {
  const url = `${endpointOf(c, d).replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  let text = '';
  let finish: string | undefined;
  let blocked: string | undefined;
  const config = geminiConfig(model, req);
  try {
    await postStream(c, url, { 'x-goog-api-key': c.apiKey }, {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig: config,
    }, signal, watchdog, data => {
      blocked ??= data?.promptFeedback?.blockReason;
      const candidate = data?.candidates?.[0];
      finish = candidate?.finishReason ?? finish;
      const parts: { text?: string; thought?: boolean }[] = candidate?.content?.parts ?? [];
      const piece = parts.filter(p => !p.thought).map(p => p.text ?? '').join('');
      if (piece) {
        text += piece;
        req.onText?.(text.length, text);
      }
    }, options);
  } catch (err) {
    // A model that takes no thinking level (or not this one): ask it again without.
    if ('thinkingConfig' in config && !text && err instanceof AiError && /thinking/i.test(err.message)) {
      noThinking.add(model);
      return askGemini(c, d, req, model, signal, watchdog, options);
    }
    throw err;
  }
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
      req.onText?.(text.length, text);
    }
  });
  // Some local servers inline the reasoning as <think>…</think>; never insert it into code.
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
}

/** CLD models whose refusals the API can hand to another model by itself (server-side fallback). */
const CLAUDE_SERVER_FALLBACK = /^claude-(?:(?:fable|mythos)-5-[12]|opus-5(?:-5)?|sonnet-5-5)$/;
/** Older CLD models that take no effort setting. */
const CLAUDE_NO_EFFORT = /^claude-(?:haiku-4|3)/;
/** HTTP status of an error event that arrives in the middle of a CLD stream. */
const CLAUDE_ERROR_STATUS: Readonly<Record<string, number>> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  timeout_error: 504,
  overloaded_error: 529,
};

/** Passes a response on and feeds the watchdog with every piece of its body, ping events included. */
function watched(res: Response, watchdog: Watchdog | undefined): Response {
  if (!watchdog || !res.body) return res;
  const body = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      watchdog.kick();
      out.enqueue(chunk);
    },
  }));
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/**
 * A CLD client for one request. The SDK's own retries are off: a busy answer is sent again here, the same
 * way as for the other providers, while a usage limit goes straight back so Fallback mode can move on.
 */
function claudeClient(c: ProviderConfig, signal: AbortSignal, watchdog?: Watchdog): Anthropic {
  return new Anthropic({
    apiKey: c.apiKey,
    baseURL: c.endpoint || undefined,
    maxRetries: 0,
    fetch: async (input, init) => {
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(input, init);
        watchdog?.kick();
        if (res.ok) recordUsage(c.provider, res.headers);
        if (res.ok || !BUSY_STATUS.has(res.status) || attempt >= busyRetry.delaysMs.length) return watched(res, watchdog);
        // Busy: nothing has been received yet, so the same request can simply be sent again.
        await res.body?.cancel().catch(() => undefined);
        await pause(busyRetry.delaysMs[attempt], signal);
        watchdog?.kick();
      }
    },
  });
}

/** Turns an error the SDK reports for an answer from CLD into an AiError; leaves other errors as they are. */
function claudeError(c: ProviderConfig, err: unknown): unknown {
  if (!(err instanceof Anthropic.APIError) || err instanceof Anthropic.APIConnectionError || err instanceof Anthropic.APIUserAbortError) return err;
  const data = err.error as any;
  const status = err.status ?? CLAUDE_ERROR_STATUS[data?.error?.type] ?? 0;
  return httpError(c.provider, status, err.message, data, err.headers ?? undefined);
}

async function callClaude(c: ProviderConfig, d: ProviderDefaults, req: AiRequest, signal: AbortSignal, watchdog: Watchdog): Promise<string> {
  const label = PROVIDER_LABELS[c.provider];
  const model = c.model || d.model;
  // A short answer (an inline suggestion) asks for little thinking; thinking counts against max_tokens,
  // so it still gets room to think before it answers. Sampling settings are left out: newer models reject them.
  const short = req.maxTokens !== undefined && req.maxTokens < 1024;
  const stream = claudeClient(c, signal, watchdog).beta.messages.stream({
    model,
    max_tokens: short ? 8000 : 64000,
    system: req.system,
    messages: [{ role: 'user', content: req.user }],
    ...(CLAUDE_NO_EFFORT.test(model) ? {} : { output_config: { effort: short ? 'low' : 'medium' } }),
    // When the model declines, the API itself asks the model it recommends for that kind of request.
    ...(CLAUDE_SERVER_FALLBACK.test(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  }, { signal });
  let received = '';
  stream.on('text', delta => {
    received += delta;
    req.onText?.(received.length, received);
  });
  let message: Anthropic.Beta.BetaMessage;
  try {
    message = await stream.finalMessage();
  } catch (err) {
    throw claudeError(c, err);
  }
  if (message.stop_reason === 'refusal') {
    const category = message.stop_details?.category;
    throw new AiError(`${label} declined this request${category ? ` (${category})` : ''}. Rephrase it, select different code, or choose another provider.`);
  }
  // After a server-side fallback, only the answer of the model that took over counts.
  const lastSwitch = message.content.map(b => b.type).lastIndexOf('fallback');
  const text = message.content
    .slice(lastSwitch + 1)
    .map(b => (b.type === 'text' ? b.text : ''))
    .join('');
  if (!text.trim() && message.stop_reason === 'max_tokens') {
    throw new AiError(`${label} returned no answer: it stopped with "max_tokens". Select less code or lower Context Limit in the settings.`);
  }
  return text;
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
  if (provider === 'claude') return listClaudeModels(c, token);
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

async function listClaudeModels(c: ProviderConfig, token: vscode.CancellationToken): Promise<string[]> {
  const label = PROVIDER_LABELS[c.provider];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  const onCancel = token.onCancellationRequested(() => controller.abort());
  try {
    const ids: string[] = [];
    // Iterating the page fetches the following pages too.
    for await (const m of claudeClient(c, controller.signal).models.list({ limit: 1000 }, { signal: controller.signal })) ids.push(m.id);
    return ids.sort();
  } catch (err) {
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    const mapped = claudeError(c, err);
    if (mapped instanceof AiError) throw mapped;
    throw new AiError(`Could not list ${label} models: ${maskProviderText(errorMessage(err), label)}`);
  } finally {
    clearTimeout(timer);
    onCancel.dispose();
  }
}

export const defaultModel = (provider: AiProvider): string => (provider === 'copilot' ? 'auto' : DEFAULTS[provider].model);

async function callCopilot(c: ProviderConfig, req: AiRequest, token: vscode.CancellationToken): Promise<string> {
  const [model] = await copilotModels(c.model || undefined);
  if (!model) throw new AiError('COP is not available in VS Code. Sign in to COP and try again.', undefined, 'unavailable');
  const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(`${req.system}\n\n${req.user}`)], {}, token);
  let out = '';
  for await (const chunk of response.text) {
    out += chunk;
    req.onText?.(out.length, out);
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
    const call = provider === 'gemini-3.5-flash' ? callGemini : provider === 'claude' ? callClaude : callOpenAiCompatible;
    return stripFences(await call(c, d, req, controller.signal, watchdog));
  } catch (err) {
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    if (watchdog.expired === 'first') {
      throw new AiError(`${label} did not start answering within ${FIRST_DATA_TIMEOUT_MS / 60_000} minutes. Try again, or pick a faster model with "Workflow Optimizer: Select Model".`, 'selectModel');
    }
    if (watchdog.expired === 'idle') throw new AiError(`${label} stopped answering: nothing arrived for ${IDLE_TIMEOUT_MS / 1000}s.`);
    if (err instanceof AiError) throw err;
    // No connection (a LOCAL server that is not running, a network problem): Fallback mode tries the next provider.
    throw new AiError(`Could not reach ${label}: ${maskProviderText(errorMessage(err), label)}`, undefined, 'unavailable');
  } finally {
    watchdog.stop();
    onCancel.dispose();
  }
}
