import * as vscode from 'vscode';
import { PROVIDER_LABELS, errorMessage, setProvider, settings } from '../config';
import { listModels } from './client';
import { KEYED_PROVIDERS, KeyedProvider, providerForKey, setKeyField, storeKey, storedKey } from './credentials';
import { recordError } from '../errorReport';

async function pickProvider(title: string, onlyWithKey: boolean): Promise<KeyedProvider | undefined> {
  const preferred = settings().provider;
  const items: (vscode.QuickPickItem & { provider: KeyedProvider })[] = [];
  for (const provider of KEYED_PROVIDERS) {
    const hasKey = (await storedKey(provider)) !== '';
    if (onlyWithKey && !hasKey) continue;
    items.push({ label: PROVIDER_LABELS[provider], description: hasKey ? 'key stored' : 'no key', provider });
  }
  if (!items.length) {
    void vscode.window.showInformationMessage('No API keys are stored in encrypted storage.');
    return undefined;
  }
  items.sort((a, b) => Number(b.provider === preferred) - Number(a.provider === preferred));
  return (await vscode.window.showQuickPick(items, { title, placeHolder: 'Select a provider' }))?.provider;
}

/** Checks a freshly stored key by listing the provider's models; offers to make it the selected provider. */
export async function verifyKey(provider: KeyedProvider): Promise<void> {
  const label = PROVIDER_LABELS[provider];
  try {
    const models = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Workflow Optimizer: verifying the ${label} API key…`, cancellable: true },
      (_progress, token) => listModels(token, provider),
    );
    const s = settings();
    const switchAction = s.enhancerMode !== 'Fallback' && provider !== s.provider ? [`Use ${label}`] : [];
    const choice = await vscode.window.showInformationMessage(
      `${label} API key saved to encrypted storage and verified (${models.length} models available).`,
      ...switchAction,
    );
    if (choice) await setProvider(provider);
  } catch (err) {
    if (!(err instanceof vscode.CancellationError)) {
      recordError('API key check', err);
      void vscode.window.showWarningMessage(`${label} API key saved to encrypted storage, but verification failed: ${errorMessage(err)}`);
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
    placeHolder: provider === 'local' ? 'Optional; most LOCAL servers need no key' : `Paste the ${label} API key`,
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
  await setKeyField(provider, key !== '');
  if (!key) {
    void vscode.window.showInformationMessage(`${label} API key removed.`);
    return;
  }
  await verifyKey(provider);
}

export async function clearApiKeyCommand(): Promise<void> {
  const provider = await pickProvider('Workflow Optimizer: Remove API Key', true);
  if (!provider) return;
  await storeKey(provider, '');
  await setKeyField(provider, false);
  void vscode.window.showInformationMessage(`${PROVIDER_LABELS[provider]} API key removed from encrypted storage.`);
}
