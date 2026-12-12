import * as vscode from 'vscode';

export type AiProvider = 'gemini-3.5-flash' | 'groq' | 'copilot' | 'local';

export interface Settings {
  enable: boolean;
  enableEnhancer: boolean;
  aiProvider: AiProvider;
  apiKey: string;
  endpoint: string;
  model: string;
  enableInlineHelper: boolean;
  inlineTriggerMode: 'AUTO' | 'MANUAL';
  inlineDelayMs: number;
}

const PROVIDER_KEY = 'inlineProvider';
/** Name of the provider setting before 0.4.0; still read until migrateProviderSetting() moves it. */
const LEGACY_PROVIDER_KEY = 'aiProvider';

const explicitValue = <T>(c: vscode.WorkspaceConfiguration, key: string): T | undefined => {
  const info = c.inspect<T>(key);
  return info?.workspaceFolderValue ?? info?.workspaceValue ?? info?.globalValue;
};

function provider(c: vscode.WorkspaceConfiguration): AiProvider {
  return explicitValue<AiProvider>(c, PROVIDER_KEY) ?? explicitValue<AiProvider>(c, LEGACY_PROVIDER_KEY) ?? 'gemini-3.5-flash';
}

export function settings(scope?: vscode.ConfigurationScope): Settings {
  const c = vscode.workspace.getConfiguration('workflowOptimizer', scope);
  return {
    enable: c.get<boolean>('enable', true),
    enableEnhancer: c.get<boolean>('enableEnhancer', true),
    aiProvider: provider(c),
    apiKey: c.get<string>('apiKey', '').trim(),
    endpoint: c.get<string>('endpoint', '').trim(),
    model: c.get<string>('model', '').trim(),
    enableInlineHelper: c.get<boolean>('enableInlineHelper', true),
    inlineTriggerMode: c.get<'AUTO' | 'MANUAL'>('inlineTriggerMode', 'AUTO'),
    inlineDelayMs: Math.max(0, c.get<number>('inlineDelayMs', 700)),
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

export const setProvider = (value: AiProvider): Promise<void> => updateSetting(PROVIDER_KEY, value);

/** Moves a pre-0.4.0 `aiProvider` value to `inlineProvider` (user and workspace settings). */
export async function migrateProviderSetting(): Promise<void> {
  const c = vscode.workspace.getConfiguration('workflowOptimizer');
  const legacy = c.inspect<AiProvider>(LEGACY_PROVIDER_KEY);
  const current = c.inspect<AiProvider>(PROVIDER_KEY);
  const targets = [
    [vscode.ConfigurationTarget.Global, legacy?.globalValue, current?.globalValue],
    [vscode.ConfigurationTarget.Workspace, legacy?.workspaceValue, current?.workspaceValue],
  ] as const;
  for (const [target, oldValue, newValue] of targets) {
    if (oldValue === undefined) continue;
    if (newValue === undefined) await c.update(PROVIDER_KEY, oldValue, target);
    await c.update(LEGACY_PROVIDER_KEY, undefined, target);
  }
}

export const isHtml = (doc: vscode.TextDocument): boolean =>
  doc.languageId === 'html' && ['file', 'vscode-remote'].includes(doc.uri.scheme);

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
