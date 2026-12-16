import * as vscode from 'vscode';
import { AiProvider, PROVIDERS, PROVIDER_LABELS, errorMessage, isEnabled, maskModel, settings } from '../config';
import { defaultModel, listModels } from './client';
import { storeModel, storedModel } from './credentials';
import { enhancerChain } from './routing';
import { SEND_REPORT, recordError, reportButton, sendReport } from '../errorReport';

/** Remembers one model per provider; the provider Workflow Enhancer uses first is offered first. */
export async function selectModelCommand(): Promise<void> {
  if (!isEnabled()) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return;
  }
  const first = enhancerChain(settings())[0];
  const providers = [first, ...PROVIDERS.filter(p => p !== first)];
  const pickedProvider = await vscode.window.showQuickPick(
    providers.map(p => ({ label: PROVIDER_LABELS[p], description: storedModel(p) ? maskModel(storedModel(p)) : 'provider default', provider: p as AiProvider })),
    { title: 'Workflow Optimizer: Select Model', placeHolder: 'Which provider’s model do you want to change?' },
  );
  if (!pickedProvider) return;
  const provider = pickedProvider.provider;
  const label = PROVIDER_LABELS[provider];

  let models: string[];
  try {
    models = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Workflow Optimizer: loading ${label} models…`, cancellable: true },
      (_p, token) => listModels(token, provider),
    );
  } catch (err) {
    if (!(err instanceof vscode.CancellationError)) {
      const entry = recordError('Select Model', err);
      void vscode.window.showErrorMessage(`Could not load models: ${errorMessage(err)}`, ...reportButton())
        .then(choice => (choice === SEND_REPORT ? sendReport(entry) : undefined));
    }
    return;
  }
  if (!models.length) {
    void vscode.window.showWarningMessage(`${label} returned no available models.`);
    return;
  }

  const fallback = defaultModel(provider);
  const current = storedModel(provider) || fallback;
  const items: (vscode.QuickPickItem & { value: string })[] = [
    { label: 'Provider default', description: maskModel(fallback), value: '' },
    { label: '', kind: vscode.QuickPickItemKind.Separator, value: '' },
    ...models.map(id => ({ label: maskModel(id), description: id === current ? 'current' : undefined, value: id })),
  ];
  const picked = await vscode.window.showQuickPick(items, { title: `Select ${label} model`, placeHolder: `Current: ${maskModel(current)}` });
  if (!picked) return;

  await storeModel(provider, picked.value);
  void vscode.window.showInformationMessage(`${label} will use model: ${picked.value ? maskModel(picked.value) : `${maskModel(fallback)} (provider default)`}.`);
}
