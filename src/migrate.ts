import * as vscode from 'vscode';
import { LEGACY_PROVIDER_KEYS, LOCAL_ENDPOINT_KEY, PROVIDER_KEY, PROVIDER_LABELS, parseProvider, settings } from './config';
import { providerForKey, setKeyField, storeKey, storeModel, storedKey, storedModel } from './ai/credentials';

/**
 * Moves settings of earlier versions into the current ones (user and workspace settings), then removes them:
 * - aiProvider / inlineProvider ("groq") → selected/PreferredProvider ("GQ")
 * - endpoint → LOCAL.endpoint (when it pointed at the local server)
 * - model → the remembered model of the provider it was used with
 * - apiKey (plain text) → encrypted storage of the provider it belongs to
 */
export async function migrateSettings(): Promise<void> {
  const c = vscode.workspace.getConfiguration('workflowOptimizer');
  const provider = settings().provider;
  const targets = [
    [vscode.ConfigurationTarget.Global, 'globalValue'],
    [vscode.ConfigurationTarget.Workspace, 'workspaceValue'],
  ] as const;
  const value = <T>(key: string, field: (typeof targets)[number][1]): T | undefined => c.inspect<T>(key)?.[field];
  let movedKey: string | undefined;

  for (const [target, field] of targets) {
    for (const key of LEGACY_PROVIDER_KEYS) {
      const old = parseProvider(value(key, field));
      if (value(key, field) === undefined) continue;
      if (old && value(PROVIDER_KEY, field) === undefined) await c.update(PROVIDER_KEY, PROVIDER_LABELS[old], target);
      await c.update(key, undefined, target);
    }

    const endpoint = value<string>('endpoint', field);
    if (endpoint !== undefined) {
      if (endpoint.trim() && (provider === 'local' || /localhost|127\.0\.0\.1|\[::1\]/.test(endpoint)) && value(LOCAL_ENDPOINT_KEY, field) === undefined) {
        await c.update(LOCAL_ENDPOINT_KEY, endpoint.trim(), target);
      }
      await c.update('endpoint', undefined, target);
    }

    const model = value<string>('model', field);
    if (model !== undefined) {
      if (model.trim() && !storedModel(provider)) await storeModel(provider, model.trim());
      await c.update('model', undefined, target);
    }

    const apiKey = value<string>('apiKey', field)?.trim();
    if (apiKey !== undefined) {
      const owner = providerForKey(apiKey) ?? (provider === 'copilot' ? undefined : provider);
      if (apiKey && owner) {
        if (!(await storedKey(owner))) await storeKey(owner, apiKey);
        await setKeyField(owner, true);
        movedKey = PROVIDER_LABELS[owner];
      }
      await c.update('apiKey', undefined, target);
    }
  }

  if (movedKey) {
    void vscode.window.showInformationMessage(`Workflow Optimizer: the ${movedKey} API key was moved from settings.json to encrypted storage.`);
  }
}
