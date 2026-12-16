import * as vscode from 'vscode';

/** Internal provider ids, used in secret and state names. Users only ever see PROVIDER_LABELS. */
export type AiProvider = 'gemini-3.5-flash' | 'groq' | 'claude' | 'copilot' | 'local';
export type EnhancerMode = 'Select' | 'Hybrid' | 'Fallback';
export type EnhancerApply = 'Automatic' | 'Preview first';

export const PROVIDER_LABELS: Readonly<Record<AiProvider, string>> = {
  'gemini-3.5-flash': 'GEM-3.5-f',
  groq: 'GQ',
  claude: 'CLD',
  copilot: 'COP',
  local: 'LOCAL',
};
export const PROVIDERS = Object.keys(PROVIDER_LABELS) as AiProvider[];
const MODES: readonly EnhancerMode[] = ['Select', 'Hybrid', 'Fallback'];

export const PROVIDER_KEY = 'selected/PreferredProvider';
export const LOCAL_ENDPOINT_KEY = 'LOCAL Endpoint';
/** Provider settings of earlier versions, still read until migrateSettings() moves them. */
export const LEGACY_PROVIDER_KEYS = ['inlineProvider', 'aiProvider'] as const;

/** Accepts a label ("GQ") or an id from settings written before 0.6.0 ("groq"). */
export const parseProvider = (value: unknown): AiProvider | undefined =>
  PROVIDERS.find(p => value === p || value === PROVIDER_LABELS[p]);

export interface Settings {
  enable: boolean;
  enableEnhancer: boolean;
  enhancerMode: EnhancerMode;
  /** Automatic: the answer is written into the code while it arrives; Preview first: Preview and Apply. */
  enhancerApply: EnhancerApply;
  /** Fallback mode: % of a reported limit after which a provider is tried last. */
  fallbackThreshold: number;
  /** The selected (Select mode) or preferred (Hybrid mode) provider. */
  provider: AiProvider;
  enableInlineHelper: boolean;
  inlineTriggerMode: 'AUTO' | 'MANUAL';
  inlineDelayMs: number;
  localEndpoint: string;
  /** Characters of project files and attachments sent with one Workflow Enhancer request. */
  contextLimit: number;
  enableJsTemplates: boolean;
  enablePageCheck: boolean;
  enablePhpSqlTemplates: boolean;
}

const explicitValue = <T>(c: vscode.WorkspaceConfiguration, key: string): T | undefined => {
  const info = c.inspect<T>(key);
  return info?.workspaceFolderValue ?? info?.workspaceValue ?? info?.globalValue;
};

function provider(c: vscode.WorkspaceConfiguration): AiProvider {
  for (const key of [PROVIDER_KEY, ...LEGACY_PROVIDER_KEYS]) {
    const value = parseProvider(explicitValue(c, key));
    if (value) return value;
  }
  return parseProvider(c.get(PROVIDER_KEY)) ?? 'copilot';
}

export function settings(scope?: vscode.ConfigurationScope): Settings {
  const c = vscode.workspace.getConfiguration('workflowOptimizer', scope);
  const mode = c.get<string>('enhancerMode', 'Hybrid');
  return {
    enable: c.get<boolean>('enable', true),
    enableEnhancer: c.get<boolean>('enableEnhancer', false),
    enhancerMode: MODES.find(m => m === mode) ?? 'Hybrid',
    enhancerApply: c.get<string>('enhancerApply', 'Automatic') === 'Preview first' ? 'Preview first' : 'Automatic',
    fallbackThreshold: Math.min(100, Math.max(1, c.get<number>('fallbackThreshold', 75))),
    provider: provider(c),
    enableInlineHelper: c.get<boolean>('enableInlineHelper', true),
    inlineTriggerMode: c.get<'AUTO' | 'MANUAL'>('inlineTriggerMode', 'AUTO'),
    inlineDelayMs: Math.max(0, c.get<number>('inlineDelayMs', 700)),
    localEndpoint: c.get<string>(LOCAL_ENDPOINT_KEY, '').trim(),
    contextLimit: Math.max(2000, c.get<number>('contextLimit', 20000)),
    enableJsTemplates: c.get<boolean>('enableJsTemplates', true),
    enablePageCheck: c.get<boolean>('enablePageCheck', true),
    enablePhpSqlTemplates: c.get<boolean>('enablePhpSqlTemplates', true),
  };
}

export const isEnabled = (scope?: vscode.ConfigurationScope): boolean => settings(scope).enable;

/** Writes a setting where it is currently defined (workspace beats user), so the change takes effect. */
export async function updateSetting(key: string, value: unknown): Promise<void> {
  const c = vscode.workspace.getConfiguration('workflowOptimizer');
  const info = c.inspect(key);
  const target = info?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await c.update(key, value, target);
}

export const setProvider = (value: AiProvider): Promise<void> => updateSetting(PROVIDER_KEY, PROVIDER_LABELS[value]);
export const setMode = (value: EnhancerMode): Promise<void> => updateSetting('enhancerMode', value);

/** Languages whose files are HTML pages: plain HTML, and PHP (HTML with PHP blocks). */
export const MARKUP_LANGUAGES = ['html', 'php'];
export const isMarkupLanguage = (languageId: string): boolean => MARKUP_LANGUAGES.includes(languageId);

/** A saved HTML or PHP page (CSS sync needs a folder on disk). */
export const isPageFile = (doc: vscode.TextDocument): boolean =>
  isMarkupLanguage(doc.languageId) && ['file', 'vscode-remote'].includes(doc.uri.scheme);

// Re-entrancy guard: counter-backed so overlapping programmatic edits cannot reset it early.
let editDepth = 0;
export const isApplyingEdit = (): boolean => editDepth > 0;

export async function guardedEdit<T>(apply: () => Thenable<T>): Promise<T> {
  editDepth++;
  try {
    return await apply();
  } finally {
    editDepth--;
  }
}

export function indentUnit(doc: vscode.TextDocument): string {
  const ed = vscode.window.visibleTextEditors.find(e => e.document === doc);
  if (ed && ed.options.insertSpaces === false) return '\t';
  const size = typeof ed?.options.tabSize === 'number' ? ed.options.tabSize : 4;
  return ' '.repeat(size);
}

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Hides which services are behind the providers: names, hosts and model ids in error texts from
 * a provider become its label (e.g. "GQ").
 */
const MODEL_BRANDS = /(?:meta-llama|moonshotai|openai|google|anthropic|groq|gemini|gemma|gpt|llama|qwen|deepseek|mistral|mixtral|claude|kimi|grok|copilot)[-\/_ ]?/gi;

/** A model id without the vendor's name: "openai/gpt-oss-120b" → "oss-120b", "gemini-flash-latest" → "flash-latest". */
export const maskModel = (id: string): string =>
  id.replace(MODEL_BRANDS, '').replace(/\//g, '-').replace(/^[-_.]+|[-_.]+$/g, '') || 'model';

export function maskProviderText(text: string, label?: string): string {
  return text.replace(
    /[\w.\/:@-]*(?:gemini|google|generativelanguage|groq|copilot|github|openai|gpt-oss|gpt-\d|llama|ollama|lm ?studio|anthropic|claude|gemma|qwen|deepseek|mistral|mixtral|moonshot|kimi)[\w.\/:@-]*/gi,
    found => {
      // Keep sentence punctuation the pattern swallowed ("…googleapis.com/v1beta: fetch failed").
      const match = found.replace(/[.:]+$/, '');
      const tail = found.slice(match.length);
      return mask(match.toLowerCase()) + tail;
    },
  );

  function mask(lower: string): string {
    if (/gemini|google|generativelanguage/.test(lower)) return label ?? 'GEM-3.5-f';
    if (/groq/.test(lower)) return label ?? 'GQ';
    if (/anthropic|claude/.test(lower)) return label ?? 'CLD';
    if (/copilot|github/.test(lower)) return label ?? 'COP';
    return label ?? 'the provider';
  }
}
