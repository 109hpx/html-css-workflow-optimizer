import * as path from 'path';
import * as vscode from 'vscode';

/**
 * The folder Workflow Enhancer may read, create and overwrite files in. Kept in memory only, so it is
 * forgotten when VS Code (or the window) is closed and asked for again in the next session.
 */
let allowed: vscode.Uri | undefined;
/** The user picked "Only This File": do not ask again in this session. */
let declined = false;
const changed = new vscode.EventEmitter<void>();

export const onDidChangeFolderAccess = changed.event;
export const allowedFolder = (): vscode.Uri | undefined => allowed;
export const folderName = (uri: vscode.Uri): string => path.basename(uri.fsPath) || uri.fsPath;

export function allowFolder(uri: vscode.Uri): void {
  allowed = uri;
  declined = false;
  changed.fire();
}

export function revokeFolder(): void {
  allowed = undefined;
  declined = true;
  changed.fire();
}

/** True when `uri` is `folder` itself or inside it. */
export function isInside(folder: vscode.Uri, uri: vscode.Uri): boolean {
  if (folder.scheme !== uri.scheme || folder.authority !== uri.authority) return false;
  const rel = path.relative(folder.fsPath, uri.fsPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** `folder`-relative path with forward slashes. */
export const relativePath = (folder: vscode.Uri, uri: vscode.Uri): string => path.relative(folder.fsPath, uri.fsPath).split(path.sep).join('/');

/**
 * Resolves a path written by the provider ("css/style.css") inside `folder`. Absolute paths, drive letters and
 * paths that climb out of the folder ("../x") are refused.
 */
export function resolveInside(folder: vscode.Uri, written: string): vscode.Uri | undefined {
  const clean = written.trim().replace(/^["'`]|["'`]$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || /^[a-z]:/i.test(clean) || /^[a-z][\w+.-]*:\/\//i.test(clean)) return undefined;
  const parts = clean.split('/').filter(p => p && p !== '.');
  if (!parts.length || parts.some(p => p === '..')) return undefined;
  const uri = vscode.Uri.joinPath(folder, ...parts);
  return isInside(folder, uri) && uri.fsPath !== folder.fsPath ? uri : undefined;
}

/** The folder to suggest for a document: its workspace folder, else the folder it is in. */
function suggestedFolder(doc: vscode.TextDocument): vscode.Uri | undefined {
  const ws = vscode.workspace.getWorkspaceFolder(doc.uri)?.uri;
  if (ws) return ws;
  if (doc.uri.scheme === 'file') return vscode.Uri.joinPath(doc.uri, '..');
  return vscode.workspace.workspaceFolders?.[0]?.uri;
}

/** Lets the user pick any folder; grants access to it. */
export async function chooseFolder(start?: vscode.Uri): Promise<vscode.Uri | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    defaultUri: start ?? allowed,
    openLabel: 'Allow Access',
    title: 'Workflow Enhancer: folder it may read and write',
  });
  if (!picked?.[0]) return undefined;
  allowFolder(picked[0]);
  return picked[0];
}

/**
 * The folder Workflow Enhancer may use for `doc`. Asks once per session; the answer is kept until VS Code is
 * closed. Returns undefined when only the current file may be changed.
 */
export async function ensureFolderAccess(doc: vscode.TextDocument): Promise<vscode.Uri | undefined> {
  if (allowed && (doc.uri.scheme !== 'file' || isInside(allowed, doc.uri))) return allowed;
  if (declined) return undefined;
  const suggested = suggestedFolder(doc);
  const message = allowed
    ? `This file is outside "${folderName(allowed)}". Allow Workflow Enhancer to read, create and overwrite files in "${suggested ? folderName(suggested) : 'another folder'}" until VS Code is closed?`
    : `Allow Workflow Enhancer to read, create and overwrite files in "${suggested ? folderName(suggested) : 'a folder'}" until VS Code is closed? It can then put CSS and JavaScript in their own files.`;
  const buttons = suggested ? ['Allow', 'Choose Folder…', 'Only This File'] : ['Choose Folder…', 'Only This File'];
  const choice = await vscode.window.showInformationMessage(message, ...buttons);
  if (choice === 'Allow' && suggested) {
    allowFolder(suggested);
    return suggested;
  }
  if (choice === 'Choose Folder…') return chooseFolder(suggested);
  if (choice === 'Only This File') {
    declined = true;
    changed.fire();
  }
  return undefined;
}

/** Folder access from the menu, the Command Palette or the Explorer context menu (`target` is the clicked folder). */
export async function folderAccessCommand(target?: unknown): Promise<void> {
  if (target instanceof vscode.Uri) {
    const stat = await vscode.workspace.fs.stat(target);
    const folder = stat.type & vscode.FileType.Directory ? target : vscode.Uri.joinPath(target, '..');
    allowFolder(folder);
    void vscode.window.showInformationMessage(`Workflow Enhancer may read and write files in "${folderName(folder)}" until VS Code is closed.`);
    return;
  }
  const doc = vscode.window.activeTextEditor?.document;
  const suggested = doc ? suggestedFolder(doc) : vscode.workspace.workspaceFolders?.[0]?.uri;
  const items: (vscode.QuickPickItem & { run: () => unknown })[] = [];
  if (suggested && suggested.toString() !== allowed?.toString()) {
    items.push({ label: `$(check) Allow "${folderName(suggested)}"`, description: suggested.fsPath, run: () => allowFolder(suggested) });
  }
  items.push({ label: '$(folder-opened) Choose Folder…', run: () => chooseFolder(suggested) });
  if (allowed) items.push({ label: `$(close) Revoke access to "${folderName(allowed)}"`, description: 'only the current file is changed', run: revokeFolder });
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Workflow Enhancer: Folder Access',
    placeHolder: allowed ? `Allowed until VS Code is closed: ${allowed.fsPath}` : 'No folder allowed: only the current file is changed',
  });
  await picked?.run();
}

export function disposeFolderAccess(): vscode.Disposable {
  return changed;
}
