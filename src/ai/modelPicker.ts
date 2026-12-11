import * as vscode from 'vscode';
import { errorMessage, isEnabled, settings } from '../config';
import { defaultModel, listModels } from './client';

export async function selectModelCommand(): Promise<void> {
  if (!isEnabled()) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return;
  }
  const s = settings();
  let models: string[];
  try {
    models = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Workflow Optimizer: loading ${s.aiProvider} models…`, cancellable: true },
      (_p, token) => listModels(token),
    );
  } catch (err) {
    if (!(err instanceof vscode.CancellationError)) void vscode.window.showErrorMessage(`Could not load models: ${errorMessage(err)}`);
    return;
  }
  if (!models.length) {
    void vscode.window.showWarningMessage(`The provider "${s.aiProvider}" returned no available models.`);
    return;
  }

  const fallback = defaultModel(s);
  const current = s.model || fallback;
  const items: (vscode.QuickPickItem & { value: string })[] = [
    { label: 'Provider default', description: fallback + (models.includes(fallback) || s.aiProvider === 'copilot' ? '' : ' (not offered by the provider)'), value: '' },
    { label: '', kind: vscode.QuickPickItemKind.Separator, value: '' },
    ...models.map(id => ({ label: id, description: id === current ? 'current' : undefined, value: id })),
  ];
  const picked = await vscode.window.showQuickPick(items, { title: `Select ${s.aiProvider} model`, placeHolder: `Current: ${current}`, matchOnDescription: true });
  if (!picked) return;

  const config = vscode.workspace.getConfiguration('workflowOptimizer');
  const target = config.inspect('model')?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await config.update('model', picked.value || undefined, target);
  void vscode.window.showInformationMessage(`Workflow Optimizer will use model: ${picked.value || `${fallback} (provider default)`}.`);
}
