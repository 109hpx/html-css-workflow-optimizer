import * as vscode from 'vscode';
import { errorMessage, isEnabled } from '../config';
import { defaultModel, listModels } from './client';
import { PROVIDER_LABELS, effectiveSettings, storeModel } from './credentials';

/** Removes the global `workflowOptimizer.model` override so per-provider choices take effect. */
async function clearModelOverride(): Promise<boolean> {
  const config = vscode.workspace.getConfiguration('workflowOptimizer');
  const info = config.inspect<string>('model');
  let cleared = false;
  if (info?.globalValue) {
    await config.update('model', undefined, vscode.ConfigurationTarget.Global);
    cleared = true;
  }
  if (info?.workspaceValue) {
    await config.update('model', undefined, vscode.ConfigurationTarget.Workspace);
    cleared = true;
  }
  return cleared;
}

export async function selectModelCommand(): Promise<void> {
  if (!isEnabled()) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return;
  }
  const s = await effectiveSettings();
  const label = PROVIDER_LABELS[s.aiProvider];
  let models: string[];
  try {
    models = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Workflow Optimizer: loading ${label} models…`, cancellable: true },
      (_p, token) => listModels(token),
    );
  } catch (err) {
    if (!(err instanceof vscode.CancellationError)) void vscode.window.showErrorMessage(`Could not load models: ${errorMessage(err)}`);
    return;
  }
  if (!models.length) {
    void vscode.window.showWarningMessage(`${label} returned no available models.`);
    return;
  }

  const fallback = defaultModel(s);
  const current = s.model || fallback;
  const items: (vscode.QuickPickItem & { value: string })[] = [
    { label: 'Provider default', description: fallback, value: '' },
    { label: '', kind: vscode.QuickPickItemKind.Separator, value: '' },
    ...models.map(id => ({ label: id, description: id === current ? 'current' : undefined, value: id })),
  ];
  const picked = await vscode.window.showQuickPick(items, { title: `Select ${label} model`, placeHolder: `Current: ${current}`, matchOnDescription: true });
  if (!picked) return;

  await storeModel(s.aiProvider, picked.value);
  const overrideCleared = await clearModelOverride();
  void vscode.window.showInformationMessage(
    `${label} will use model: ${picked.value || `${fallback} (provider default)`}.`
    + (overrideCleared ? ' The global "workflowOptimizer.model" override was removed.' : ''),
  );
}
