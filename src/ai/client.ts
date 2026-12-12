import * as vscode from 'vscode';
import { AiProvider, Settings, errorMessage, settings } from '../config';
import { PROVIDER_LABELS, effectiveSettings, providerForKey } from './credentials';

export class AiError extends Error {
  /** `fix` names the command that resolves the problem, e.g. a missing or rejected API key. */
  constructor(message: string, readonly fix?: 'setApiKey' | 'selectModel') {
    super(message);
  }
}

export interface AiRequest {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
}

interface ProviderDefaults {
  endpoint: string;
  model: string;
  needsKey: boolean;
}

const REQUEST_TIMEOUT_MS = 60_000;

const DEFAULTS: Record<Exclude<AiProvider, 'copilot'>, ProviderDefaults> = {
  // The setting value keeps its original name; the API itself has no "gemini-3.5-flash" model id.
  'gemini-3.5-flash': { endpoint: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-flash-latest', needsKey: true },
  groq: { endpoint: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b', needsKey: true },
  local: { endpoint: 'http://localhost:11434/v1/chat/completions', model: 'llama3.2', needsKey: false },
};

const SET_KEY_HINT = 'Run "Workflow Optimizer: Set API Key".';

/** Validates that a usable key is configured for the provider before any request is sent. */
function assertKey(s: Settings, d: ProviderDefaults): void {
  const label = PROVIDER_LABELS[s.aiProvider];
  if (d.needsKey && !s.apiKey) throw new AiError(`No API key stored for ${label}. ${SET_KEY_HINT}`, 'setApiKey');
  const owner = providerForKey(s.apiKey);
  if (owner && owner !== s.aiProvider && s.aiProvider !== 'local') {
    throw new AiError(`The ${label} API key looks like a ${PROVIDER_LABELS[owner]} key. ${SET_KEY_HINT}`, 'setApiKey');
  }
}

function httpError(status: number, raw: string, data: any): AiError {
  const detail = data?.error?.message ?? data?.error ?? raw;
  const text = String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 300);
  if (status === 401 || status === 403 || /api.?key/i.test(text)) {
    return new AiError(`HTTP ${status}: ${text} The key may be revoked or belong to another provider. ${SET_KEY_HINT}`, 'setApiKey');
  }
  if (status === 404 || /model|decommission/i.test(text)) {
    return new AiError(`HTTP ${status}: ${text} Run "Workflow Optimizer: Select Model" to pick an available model.`, 'selectModel');
  }
  return new AiError(`HTTP ${status}: ${text}`);
}

/** True when the active provider can be called without prompting the user for configuration. */
export function providerReady(s: Settings = settings()): boolean {
  return s.aiProvider === 'copilot' || !DEFAULTS[s.aiProvider].needsKey || s.apiKey !== '';
}

/** Removes a single wrapping markdown fence if the model added one despite instructions. */
export function stripFences(text: string): string {
  const m = /^\s*```[\w+#.-]*[^\S\r\n]*\r?\n([\s\S]*?)\r?\n?```\s*$/.exec(text);
  return m ? m[1] : text;
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<any> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const raw = await res.text();
  let data: any;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = undefined;
  }
  if (!res.ok) throw httpError(res.status, raw, data);
  if (data === undefined) throw new AiError('The provider returned a non-JSON response.');
  return data;
}

async function callGemini(s: Settings, d: ProviderDefaults, req: AiRequest, signal: AbortSignal): Promise<string> {
  const base = (s.endpoint || d.endpoint).replace(/\/+$/, '');
  const url = `${base}/models/${encodeURIComponent(s.model || d.model)}:generateContent`;
  const data = await postJson(url, { 'x-goog-api-key': s.apiKey }, {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: 'user', parts: [{ text: req.user }] }],
    generationConfig: { temperature: req.temperature ?? 0.2 },
  }, signal);
  const parts: { text?: string; thought?: boolean }[] = data?.candidates?.[0]?.content?.parts ?? [];
  return parts.filter(p => !p.thought).map(p => p.text ?? '').join('');
}

async function callOpenAiCompatible(s: Settings, d: ProviderDefaults, req: AiRequest, signal: AbortSignal): Promise<string> {
  const headers: Record<string, string> = s.apiKey ? { Authorization: `Bearer ${s.apiKey}` } : {};
  const model = s.model || d.model;
  // Reasoning models spend tokens thinking before answering: keep effort low and leave room for the answer.
  const reasoning = /gpt-oss|qwen3|deepseek-r1|reason/i.test(model);
  const maxTokens = req.maxTokens && reasoning ? Math.max(req.maxTokens, 1024) : req.maxTokens;
  const data = await postJson(s.endpoint || d.endpoint, headers, {
    model,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.user },
    ],
    temperature: req.temperature ?? 0.2,
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
    ...(reasoning && s.aiProvider === 'groq' && /gpt-oss/i.test(model) ? { reasoning_effort: 'low' } : {}),
  }, signal);
  // Some local servers inline the reasoning as <think>…</think>; never insert it into code.
  return String(data?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>\s*/g, '');
}

async function getJson(url: string, headers: Record<string, string>, token: vscode.CancellationToken): Promise<any> {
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
    if (!res.ok) throw httpError(res.status, raw, data);
    if (data === undefined) throw new AiError('The provider returned a non-JSON response.');
    return data;
  } catch (err) {
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    throw err instanceof AiError ? err : new AiError(`Could not list models from ${url}: ${errorMessage(err)}`);
  } finally {
    clearTimeout(timer);
    onCancel.dispose();
  }
}

/** Model ids a provider (default: the active one) currently offers. */
export async function listModels(token: vscode.CancellationToken, provider?: AiProvider): Promise<string[]> {
  const s = await effectiveSettings(undefined, provider);
  if (s.aiProvider === 'copilot') {
    const models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
    return [...new Set(models.map(m => m.family))].sort();
  }
  const d = DEFAULTS[s.aiProvider];
  assertKey(s, d);
  if (s.aiProvider === 'gemini-3.5-flash') {
    const data = await getJson(`${(s.endpoint || d.endpoint).replace(/\/+$/, '')}/models?pageSize=1000`, { 'x-goog-api-key': s.apiKey }, token);
    return (data?.models ?? [])
      .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m: any) => String(m.name).replace(/^models\//, ''))
      .sort();
  }
  const base = (s.endpoint || d.endpoint).replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, '');
  const data = await getJson(`${base}/models`, s.apiKey ? { Authorization: `Bearer ${s.apiKey}` } : {}, token);
  return (data?.data ?? [])
    .filter((m: any) => m.active !== false && !/whisper|tts|orpheus|guard|embed/i.test(String(m.id)))
    .map((m: any) => String(m.id))
    .sort();
}

export const defaultModel = (s: Settings = settings()): string => (s.aiProvider === 'copilot' ? 'auto' : DEFAULTS[s.aiProvider].model);

async function callCopilot(s: Settings, req: AiRequest, token: vscode.CancellationToken): Promise<string> {
  const [model] = await vscode.lm.selectChatModels({ vendor: 'copilot', ...(s.model ? { family: s.model } : {}) });
  if (!model) throw new AiError('No GitHub Copilot chat model is available. Install GitHub Copilot and sign in.');
  const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(`${req.system}\n\n${req.user}`)], {}, token);
  let out = '';
  for await (const chunk of response.text) out += chunk;
  return out;
}

/** Sends one prompt to the configured provider. Throws CancellationError, AiError or Error. */
export async function complete(req: AiRequest, token: vscode.CancellationToken): Promise<string> {
  const s = await effectiveSettings();
  if (s.aiProvider === 'copilot') {
    try {
      return stripFences(await callCopilot(s, req, token));
    } catch (err) {
      if (token.isCancellationRequested) throw new vscode.CancellationError();
      throw err instanceof AiError ? err : new AiError(errorMessage(err));
    }
  }

  const d = DEFAULTS[s.aiProvider];
  assertKey(s, d);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCancel = token.onCancellationRequested(() => controller.abort());
  try {
    const call = s.aiProvider === 'gemini-3.5-flash' ? callGemini : callOpenAiCompatible;
    return stripFences(await call(s, d, req, controller.signal));
  } catch (err) {
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    if (controller.signal.aborted) throw new AiError(`Request timed out after ${REQUEST_TIMEOUT_MS / 1000}s.`);
    if (err instanceof AiError) throw err;
    throw new AiError(`Could not reach ${s.endpoint || d.endpoint}: ${errorMessage(err)}`);
  } finally {
    clearTimeout(timer);
    onCancel.dispose();
  }
}
