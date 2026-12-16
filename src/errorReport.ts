import * as os from 'os';
import * as vscode from 'vscode';
import { PROVIDER_LABELS, errorMessage, isEnabled, settings } from './config';
import { KEYED_PROVIDERS, storedKey } from './ai/credentials';

/**
 * Error reports: a person who hits an error may send it to the extension's author with "Send Report".
 * Nothing is ever sent without that click and a look at the exact report; code and file contents are never
 * part of it, and keys, e-mail addresses and the user name in paths are removed first.
 */

export const SEND_REPORT = 'Send Report';
const SCHEME = 'workflow-optimizer-report';
const previewUri = (): vscode.Uri => vscode.Uri.from({ scheme: SCHEME, path: '/Error report.json' });
const MAX_RECENT = 10;
const MAX_ERROR_CHARS = 3000;
const MAX_DESCRIPTION_CHARS = 1000;
const SEND_TIMEOUT_MS = 15_000;

interface RecordedError {
  feature: string;
  message: string;
  time: string;
  details: Record<string, string>;
}

export interface ErrorReport {
  schema: 1;
  time: string;
  extension: string;
  vscode: string;
  os: string;
  uiLanguage: string;
  feature: string;
  error?: string;
  errorTime?: string;
  details: Record<string, string>;
  description?: string;
}

let packagedUrl = '';
let extensionVersion = '';
let previewText = '';
const recent: RecordedError[] = [];
let previewChanged: vscode.EventEmitter<vscode.Uri> | undefined;

/** Where reports go: the "errorReportUrl" field of package.json. WFO_ERROR_REPORT_URL overrides it (tests). */
export const reportUrl = (): string => (process.env.WFO_ERROR_REPORT_URL ?? packagedUrl).trim();

/** Reports are offered only when this build names a server: HTTPS, or plain HTTP to this computer. */
export const reportsEnabled = (): boolean => /^(?:https:\/\/[^/\s]+|http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)\/\S*$/i.test(reportUrl());

/** The "Send Report" button for an error message, when reports are set up. */
export const reportButton = (): string[] => (reportsEnabled() ? [SEND_REPORT] : []);

export function initErrorReports(context: vscode.ExtensionContext): vscode.Disposable {
  const pkg = context.extension.packageJSON as { errorReportUrl?: unknown; version?: unknown };
  packagedUrl = typeof pkg.errorReportUrl === 'string' ? pkg.errorReportUrl : '';
  extensionVersion = typeof pkg.version === 'string' ? pkg.version : '';
  // The Command Palette lists Send Error Report only in builds that name a report server.
  void vscode.commands.executeCommand('setContext', 'workflowOptimizer.reportsEnabled', reportsEnabled());
  const changed = new vscode.EventEmitter<vscode.Uri>();
  previewChanged = changed;
  return vscode.Disposable.from(
    changed,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, { onDidChange: changed.event, provideTextDocumentContent: () => previewText }),
    vscode.commands.registerCommand('workflowOptimizer.sendErrorReport', sendErrorReportCommand),
  );
}

/** Keeps an error for "Send Error Report", newest first. Returns it so a "Send Report" button can send it. */
export function recordError(feature: string, err: unknown, doc?: vscode.TextDocument): RecordedError {
  const s = settings(doc);
  const entry: RecordedError = {
    feature,
    message: errorMessage(err),
    time: new Date().toISOString(),
    details: { enhancerMode: s.enhancerMode, provider: PROVIDER_LABELS[s.provider], ...(doc ? { fileType: doc.languageId } : {}) },
  };
  // The same error again (an automatic suggestion failing on every pause) moves up instead of filling the list.
  const same = recent.findIndex(e => e.feature === entry.feature && e.message === entry.message);
  if (same >= 0) recent.splice(same, 1);
  recent.unshift(entry);
  recent.splice(MAX_RECENT);
  return entry;
}

/** Writes a failure to the log and keeps it for "Send Error Report". */
export function logFailure(log: vscode.LogOutputChannel, feature: string, err: unknown): void {
  recordError(feature, err);
  log.error(`${feature} failed: ${errorMessage(err)}`);
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Removes what must never leave the computer: stored keys, other key-like text, e-mail addresses, the user name. */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) if (secret.length >= 8) out = out.split(secret).join('[key]');
  const home = os.homedir();
  if (home.length > 3) {
    const variants = new Set([home, home.replace(/\\/g, '/'), home.replace(/\//g, '\\')]);
    for (const v of variants) out = out.replace(new RegExp(escapeRegExp(v), 'gi'), '~');
  }
  return out
    .replace(/\b(?:sk-ant-|sk-|gsk_|AIza|AQ\.|gh[pousr]_|github_pat_|xox[abp]-)[A-Za-z0-9_.-]{8,}/g, '[key]')
    .replace(/\bBearer\s+[^\s"',]+/gi, 'Bearer [key]')
    .replace(/([?&](?:key|api[_-]?key|token|access_token|auth)=)[^&\s"']+/gi, '$1[key]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]')
    .replace(/[A-Za-z0-9_+=-]{40,}/g, '[hidden]')
    .replace(/([\\/](?:Users|home)[\\/])(?!\[user\])[^\\/\s"':]+/gi, '$1[user]');
}

async function storedSecrets(): Promise<string[]> {
  const keys = await Promise.all(KEYED_PROVIDERS.map(p => storedKey(p).catch(() => '')));
  return keys.filter(k => k.length >= 8);
}

/** The report exactly as it is shown and sent. */
export async function buildReport(entry: RecordedError | undefined, description: string): Promise<ErrorReport> {
  const secrets = await storedSecrets();
  const clean = (text: string, max: number): string => redact(text, secrets).slice(0, max);
  const report: ErrorReport = {
    schema: 1,
    time: new Date().toISOString(),
    extension: extensionVersion,
    vscode: vscode.version,
    os: `${process.platform} ${os.release()} ${process.arch}`,
    uiLanguage: vscode.env.language,
    feature: entry?.feature ?? 'Problem description',
    details: entry ? Object.fromEntries(Object.entries(entry.details).map(([k, v]) => [k, clean(v, 100)])) : {},
  };
  if (entry) {
    report.error = clean(entry.message, MAX_ERROR_CHARS);
    report.errorTime = entry.time;
  }
  const text = description.trim();
  if (text) report.description = clean(text, MAX_DESCRIPTION_CHARS);
  return report;
}

/** Sends the report; returns the id the server gave it. */
async function postReport(report: ErrorReport): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(reportUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(report),
        signal: controller.signal,
      });
    } catch {
      throw new Error(controller.signal.aborted
        ? `the report server did not answer within ${SEND_TIMEOUT_MS / 1000} seconds`
        : 'the report server could not be reached (it may be offline)');
    }
    const data = (await res.json().catch(() => undefined)) as { id?: unknown } | undefined;
    if (res.status === 429) throw new Error('the report server is receiving too many reports right now');
    if (!res.ok) throw new Error(`the report server answered HTTP ${res.status}`);
    return typeof data?.id === 'string' ? data.id : '';
  } finally {
    clearTimeout(timer);
  }
}

async function closePreview(): Promise<void> {
  const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs)
    .filter(t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === previewUri().toString());
  if (tabs.length) await vscode.window.tabGroups.close(tabs);
}

/** Asks for an optional description, shows the exact report, and sends it only after "Send". */
export async function sendReport(entry: RecordedError | undefined): Promise<void> {
  if (!reportsEnabled()) {
    void vscode.window.showInformationMessage('Error reports are not set up in this version of HTML & CSS Workflow Optimizer.');
    return;
  }
  const description = await vscode.window.showInputBox({
    title: entry ? `Send Error Report: ${entry.feature}` : 'Send Error Report',
    prompt: entry
      ? 'What were you doing when the error appeared? (optional) Do not include passwords or API keys.'
      : 'Describe the problem. Do not include passwords or API keys.',
    ignoreFocusOut: true,
    validateInput: v => (v.length > MAX_DESCRIPTION_CHARS
      ? `Keep it under ${MAX_DESCRIPTION_CHARS} characters.`
      : !entry && !v.trim() ? 'Describe the problem.' : undefined),
  });
  if (description === undefined) return;

  const report = await buildReport(entry, description);
  previewText = `${JSON.stringify(report, null, 2)}\n`;
  previewChanged?.fire(previewUri());
  // The .json name gives the preview JSON colouring; the document is read-only.
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(previewUri()), { preview: true });
  const choice = await vscode.window.showInformationMessage(
    'Send this error report to the author of HTML & CSS Workflow Optimizer? Only the text shown in the editor is sent.',
    'Send',
    'Cancel',
  );
  await closePreview();
  if (choice !== 'Send') return;

  for (;;) {
    try {
      const id = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Sending the error report…' },
        () => postReport(report),
      );
      void vscode.window.showInformationMessage(`Error report sent. Thank you!${id ? ` Report ID: ${id}` : ''}`);
      return;
    } catch (err) {
      const next = await vscode.window.showWarningMessage(`Could not send the error report: ${errorMessage(err)}.`, 'Retry', 'Copy Report');
      if (next === 'Retry') continue;
      if (next === 'Copy Report') {
        await vscode.env.clipboard.writeText(JSON.stringify(report, null, 2));
        void vscode.window.showInformationMessage('The error report was copied to the clipboard.');
      }
      return;
    }
  }
}

const ago = (iso: string): string => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
};

/** Command Palette: pick one of the recent errors (or describe a problem) and send it. */
export async function sendErrorReportCommand(): Promise<void> {
  if (!isEnabled()) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return;
  }
  if (!reportsEnabled()) {
    void vscode.window.showInformationMessage('Error reports are not set up in this version of HTML & CSS Workflow Optimizer.');
    return;
  }
  type Item = vscode.QuickPickItem & { entry?: RecordedError };
  const items: Item[] = [
    ...recent.map(entry => ({ label: `$(error) ${entry.feature}`, description: ago(entry.time), detail: entry.message.slice(0, 200), entry })),
    { label: '$(comment) Describe a problem without an error message' },
  ];
  const picked = recent.length
    ? await vscode.window.showQuickPick(items, { title: 'Send Error Report', placeHolder: 'Pick the error to send', matchOnDetail: true })
    : items[0];
  if (picked) await sendReport(picked.entry);
}
