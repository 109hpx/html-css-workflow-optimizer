import * as vscode from 'vscode';
import { AiProvider, PROVIDER_LABELS, errorMessage, settings } from '../config';

export type KeyedProvider = Exclude<AiProvider, 'copilot'>;

export const KEYED_PROVIDERS: readonly KeyedProvider[] = ['gemini-3.5-flash', 'groq', 'claude', 'local'];
/** Settings fields where a key can be pasted; the value is moved to encrypted storage at once. */
export const KEY_SETTINGS: Readonly<Record<KeyedProvider, string>> = {
  'gemini-3.5-flash': 'GEM-3-5-f API Key',
  groq: 'GQ API Key',
  claude: 'CLD API Key',
  local: 'LOCAL API Key',
};
/** What a key field shows once its key is in encrypted storage. */
export const KEY_MARKER = '•••• saved (encrypted)';

// Google keys: the classic "AIza…" and the newer "AQ.…" format. CLD keys start with "sk-ant-".
const KEY_PREFIXES: readonly [prefix: string, provider: KeyedProvider][] = [
  ['gsk_', 'groq'],
  ['AIza', 'gemini-3.5-flash'],
  ['AQ.', 'gemini-3.5-flash'],
  ['sk-ant-', 'claude'],
];
const secretName = (p: AiProvider): string => `workflowOptimizer.apiKey.${p}`;
const modelStateKey = (p: AiProvider): string => `workflowOptimizer.model.${p}`;

let secrets: vscode.SecretStorage | undefined;
let state: vscode.Memento | undefined;
const cache = new Map<string, string>();

export function initCredentials(context: vscode.ExtensionContext): vscode.Disposable {
  secrets = context.secrets;
  state = context.globalState;
  // Keys can change in another window; drop the cached copy so the next read is fresh.
  return secrets.onDidChange(e => cache.delete(e.key));
}

export const globalState = (): vscode.Memento | undefined => state;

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

/** Shows the marker in the provider's key field, or empties the field. */
export async function setKeyField(provider: KeyedProvider, stored: boolean): Promise<void> {
  await vscode.workspace.getConfiguration('workflowOptimizer')
    .update(KEY_SETTINGS[provider], stored ? KEY_MARKER : undefined, vscode.ConfigurationTarget.Global);
}

export const storedModel = (provider: AiProvider): string => state?.get<string>(modelStateKey(provider)) ?? '';

export async function storeModel(provider: AiProvider, model: string): Promise<void> {
  await state?.update(modelStateKey(provider), model || undefined);
}

/** Everything a request to one provider needs. */
export interface ProviderConfig {
  provider: AiProvider;
  apiKey: string;
  model: string;
  endpoint: string;
}

export async function providerConfig(provider: AiProvider): Promise<ProviderConfig> {
  return {
    provider,
    apiKey: await storedKey(provider),
    model: storedModel(provider),
    endpoint: provider === 'local' ? settings().localEndpoint : '',
  };
}

/**
 * Watches the GEM / GQ / CLD / LOCAL key fields in Settings: a pasted key goes to encrypted storage and the field
 * shows KEY_MARKER; clearing a field that showed the marker deletes the stored key. The fields are
 * machine-scoped, so Settings Sync never carries them to another computer.
 */
export class KeyFieldSync implements vscode.Disposable {
  /** Typing in the Settings editor saves after every pause; wait so a half-typed key is not moved. */
  static settleMs = 1500;
  private readonly last = new Map<KeyedProvider, string>();
  private readonly timers = new Map<KeyedProvider, ReturnType<typeof setTimeout>>();
  private readonly subscription: vscode.Disposable;

  constructor(private readonly onStored: (provider: KeyedProvider) => Promise<void>, private readonly log: vscode.LogOutputChannel) {
    for (const p of KEYED_PROVIDERS) this.last.set(p, this.fieldValue(p));
    this.subscription = vscode.workspace.onDidChangeConfiguration(e => {
      for (const p of KEYED_PROVIDERS) {
        if (!e.affectsConfiguration(`workflowOptimizer.${KEY_SETTINGS[p]}`)) continue;
        clearTimeout(this.timers.get(p));
        const value = this.fieldValue(p);
        this.timers.set(p, setTimeout(() => this.sync(p), value && value !== KEY_MARKER ? KeyFieldSync.settleMs : 0));
      }
    });
    // A key pasted into settings.json while the extension was not running.
    for (const p of KEYED_PROVIDERS) this.sync(p);
  }

  dispose(): void {
    this.subscription.dispose();
    for (const timer of this.timers.values()) clearTimeout(timer);
  }

  private fieldValue(provider: KeyedProvider): string {
    return (vscode.workspace.getConfiguration('workflowOptimizer').inspect<string>(KEY_SETTINGS[provider])?.globalValue ?? '').trim();
  }

  private sync(provider: KeyedProvider): void {
    const value = this.fieldValue(provider);
    const before = this.last.get(provider) ?? '';
    this.last.set(provider, value);
    void this.apply(provider, value, before).catch(err => this.log.error(`API key field sync failed: ${errorMessage(err)}`));
  }

  private async apply(provider: KeyedProvider, value: string, before: string): Promise<void> {
    if (value === KEY_MARKER) {
      // The marker without a stored key (storage was reset): empty the field so it does not mislead.
      if (!(await storedKey(provider))) await setKeyField(provider, false);
      return;
    }
    const label = PROVIDER_LABELS[provider];
    if (value) {
      await storeKey(provider, value);
      await setKeyField(provider, true);
      await this.onStored(provider);
    } else if (before === KEY_MARKER && (await storedKey(provider))) {
      await storeKey(provider, '');
      void vscode.window.showInformationMessage(`${label} API key removed from encrypted storage.`);
    }
  }
}
