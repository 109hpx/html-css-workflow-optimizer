import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { AiProvider, Settings, settings } from '../config';

export type KeyedProvider = Exclude<AiProvider, 'copilot'>;

export const KEYED_PROVIDERS: readonly KeyedProvider[] = ['groq', 'gemini-3.5-flash', 'local'];
export const PROVIDER_LABELS: Readonly<Record<AiProvider, string>> = {
  'gemini-3.5-flash': 'Gemini',
  groq: 'Groq',
  copilot: 'GitHub Copilot',
  local: 'Local server',
};

const KEY_PREFIXES: readonly [prefix: string, provider: KeyedProvider][] = [['gsk_', 'groq'], ['AIza', 'gemini-3.5-flash']];
const secretName = (p: AiProvider): string => `workflowOptimizer.apiKey.${p}`;
const modelStateKey = (p: AiProvider): string => `workflowOptimizer.model.${p}`;
const DISMISSED_STATE_KEY = 'workflowOptimizer.legacyKeyPromptDismissed';

let secrets: vscode.SecretStorage | undefined;
let state: vscode.Memento | undefined;
const cache = new Map<string, string>();

export function initCredentials(context: vscode.ExtensionContext): vscode.Disposable {
  secrets = context.secrets;
  state = context.globalState;
  // Keys can change in another window; drop the cached copy so the next read is fresh.
  return secrets.onDidChange(e => cache.delete(e.key));
}

export const providerForKey = (key: string): KeyedProvider | undefined => KEY_PREFIXES.find(([prefix]) => key.startsWith(prefix))?.[1];

export async function storedKey(provider: AiProvider): Promise<string> {
  if (provider === 'copilot' || !secrets) return '';
  const name = secretName(provider);
  let value = cache.get(name);
  if (value === undefined) {
    value = (await secrets.get(name)) ?? '';
    cache.set(name, value);
  }
  return value;
}

export async function storeKey(provider: KeyedProvider, key: string): Promise<void> {
  if (!secrets) throw new Error('Credential storage is not initialized.');
  const name = secretName(provider);
  if (key) await secrets.store(name, key);
  else await secrets.delete(name);
  cache.set(name, key);
}

export const storedModel = (provider: AiProvider): string => state?.get<string>(modelStateKey(provider)) ?? '';

export async function storeModel(provider: AiProvider, model: string): Promise<void> {
  await state?.update(modelStateKey(provider), model || undefined);
}

/**
 * Settings with the API key resolved from encrypted storage and the model chosen for this provider.
 * The plain-text `workflowOptimizer.apiKey` is only a fallback, and never sent to a provider it does not belong to.
 */
export async function effectiveSettings(scope?: vscode.ConfigurationScope, provider?: AiProvider): Promise<Settings> {
  const s = settings(scope);
  const aiProvider = provider ?? s.aiProvider;
  const legacy = s.apiKey && (providerForKey(s.apiKey) ?? aiProvider) === aiProvider ? s.apiKey : '';
  return {
    ...s,
    aiProvider,
    apiKey: (await storedKey(aiProvider)) || legacy,
    model: s.model || storedModel(aiProvider),
  };
}

export async function removeLegacyKey(): Promise<void> {
  const config = vscode.workspace.getConfiguration('workflowOptimizer');
  const info = config.inspect<string>('apiKey');
  if (info?.globalValue !== undefined) await config.update('apiKey', undefined, vscode.ConfigurationTarget.Global);
  if (info?.workspaceValue !== undefined) await config.update('apiKey', undefined, vscode.ConfigurationTarget.Workspace);
}

/** Offers once per key to move a plain-text key from settings.json into encrypted storage. */
export async function offerLegacyMigration(): Promise<void> {
  const s = settings();
  if (!s.apiKey || !state) return;
  const provider = providerForKey(s.apiKey) ?? (s.aiProvider === 'copilot' ? undefined : s.aiProvider);
  if (!provider) return;
  const fingerprint = createHash('sha256').update(s.apiKey).digest('hex').slice(0, 16);
  if (state.get(DISMISSED_STATE_KEY) === fingerprint) return;

  const label = PROVIDER_LABELS[provider];
  const choice = await vscode.window.showInformationMessage(
    `Workflow Optimizer: your ${label} API key is stored in plain text in settings.json. Move it to encrypted storage?`,
    'Move',
    'Not now',
  );
  if (choice === 'Not now') {
    await state.update(DISMISSED_STATE_KEY, fingerprint);
    return;
  }
  if (choice !== 'Move') return;
  const alreadyStored = (await storedKey(provider)) !== '';
  if (!alreadyStored) await storeKey(provider, s.apiKey);
  await removeLegacyKey();
  void vscode.window.showInformationMessage(alreadyStored
    ? `A ${label} key was already in encrypted storage; the plain-text copy was removed from settings.json.`
    : `${label} API key moved to encrypted storage and removed from settings.json.`);
}
