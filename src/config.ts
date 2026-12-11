import * as vscode from 'vscode';

export type AiProvider = 'gemini-3.5-flash' | 'groq' | 'copilot' | 'local';

export interface Settings {
  enable: boolean;
  aiProvider: AiProvider;
  apiKey: string;
  endpoint: string;
  model: string;
  enableInlineHelper: boolean;
  inlineTriggerMode: 'AUTO' | 'MANUAL';
  inlineDelayMs: number;
}

export function settings(scope?: vscode.ConfigurationScope): Settings {
  const c = vscode.workspace.getConfiguration('workflowOptimizer', scope);
  return {
    enable: c.get<boolean>('enable', true),
    aiProvider: c.get<AiProvider>('aiProvider', 'gemini-3.5-flash'),
    apiKey: c.get<string>('apiKey', '').trim(),
    endpoint: c.get<string>('endpoint', '').trim(),
    model: c.get<string>('model', '').trim(),
    enableInlineHelper: c.get<boolean>('enableInlineHelper', true),
    inlineTriggerMode: c.get<'AUTO' | 'MANUAL'>('inlineTriggerMode', 'AUTO'),
    inlineDelayMs: Math.max(0, c.get<number>('inlineDelayMs', 700)),
  };
}

export const isEnabled = (scope?: vscode.ConfigurationScope): boolean => settings(scope).enable;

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
