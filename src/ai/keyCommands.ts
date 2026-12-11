import * as vscode from 'vscode';
import { errorMessage, settings } from '../config';
import { listModels } from './client';
import { KEYED_PROVIDERS, KeyedProvider, PROVIDER_LABELS, providerForKey, removeLegacyKey, storeKey, storedKey } from './credentials';

const KEY_PLACEHOLDERS: Readonly<Record<KeyedProvider, string>> = {
  groq: 'gsk_…',
  'gemini-3.5-flash': 'AIza…',
  local: 'Optional; most local servers need no key',
};

async function pickProvider(title: string, onlyWithKey: boolean): Promise<KeyedProvider | undefined> {
  const active = settings().aiProvider;
  const items: (vscode.QuickPickItem & { provider: KeyedProvider })[] = [];
  for (const provider of KEYED_PROVIDERS) {
    const hasKey = (await storedKey(provider)) !== '';
    if (onlyWithKey && !hasKey) continue;
    items.push({
      label: PROVIDER_LABELS[provider],
      description: [hasKey ? 'key stored' : 'no key', provider === active ? 'active provider' : ''].filter(Boolean).join(' · '),
      provider,
    });
  }
  if (!items.length) {
    void vscode.window.showInformationMessage('No API keys are stored in encrypted storage.');
    return undefined;
  }
  items.sort((a, b) => Number(b.provider === active) - Number(a.provider === active));
  return (await vscode.window.showQuickPick(items, { title, placeHolder: 'Select a provider' }))?.provider;
}

async function verifyKey(provider: KeyedProvider): Promise<void> {
  const label = PROVIDER_LABELS[provider];
  try {
    const models = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Workflow Optimizer: verifying ${label} API key…`, cancellable: true },
      (_progress, token) => listModels(token, provider),
    );
    const switchAction = provider !== settings().aiProvider ? [`Use ${label}`] : [];
    const choice = await vscode.window.showInformationMessage(`${label} API key saved and verified (${models.length} models available).`, ...switchAction);
    if (choice) {
      await vscode.workspace.getConfiguration('workflowOptimizer').update('aiProvider', provider, vscode.ConfigurationTarget.Global);
    }
  } catch (err) {
    if (!(err instanceof vscode.CancellationError)) {
      void vscode.window.showWarningMessage(`${label} API key saved, but verification failed: ${errorMessage(err)}`);
    }
  }
}

export async function setApiKeyCommand(): Promise<void> {
  const provider = await pickProvider('Workflow Optimizer: Set API Key', false);
  if (!provider) return;
  const label = PROVIDER_LABELS[provider];
  const input = await vscode.window.showInputBox({
    title: `${label} API key`,
    prompt: provider === 'local'
      ? 'Leave empty to remove the stored key. Stored encrypted by VS Code, never in settings.json.'
      : 'Stored encrypted by VS Code, never in settings.json.',
    placeHolder: KEY_PLACEHOLDERS[provider],
    password: true,
    ignoreFocusOut: true,
    validateInput: value => {
      const key = value.trim();
      if (!key) return provider === 'local' ? undefined : 'Enter an API key.';
      const owner = providerForKey(key);
      return owner && owner !== provider
        ? { message: `This looks like a ${PROVIDER_LABELS[owner]} key, not a ${label} key.`, severity: vscode.InputBoxValidationSeverity.Warning }
        : undefined;
    },
  });
  if (input === undefined) return;

  const key = input.trim();
  await storeKey(provider, key);
  if (!key) {
    void vscode.window.showInformationMessage(`${label} API key removed.`);
    return;
  }
  await verifyKey(provider);

  if (settings().apiKey) {
    const choice = await vscode.window.showInformationMessage(
      'A plain-text API key is still present in settings.json. Remove it?',
      'Remove',
      'Keep',
    );
    if (choice === 'Remove') await removeLegacyKey();
  }
}

export async function clearApiKeyCommand(): Promise<void> {
  const provider = await pickProvider('Workflow Optimizer: Remove API Key', true);
  if (!provider) return;
  await storeKey(provider, '');
  void vscode.window.showInformationMessage(`${PROVIDER_LABELS[provider]} API key removed from encrypted storage.`);
}
