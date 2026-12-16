import * as path from 'path';
import * as vscode from 'vscode';
import { guardedEdit } from '../config';
import { EnhancerAnswer } from './answerFormat';
import { isInside, relativePath, resolveInside } from './folderAccess';
import { normalizeEol } from './inlinePreview';

export interface FileChange {
  uri: vscode.Uri;
  /** Path relative to the allowed folder. */
  path: string;
  /** Shown to the user: "css/style.css (new)". */
  label: string;
  kind: 'selection' | 'new' | 'overwrite';
  content: string;
}

export interface PlannedChanges {
  changes: FileChange[];
  /** Paths the provider wrote that are outside the allowed folder; never written. */
  refused: string[];
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

async function currentText(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
  if (open) return open.getText();
  try {
    return new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}

/** Turns an answer into file changes inside `folder`, dropping files whose content would stay the same. */
/** Local href and src values of a page ("style.css", "../js/app.js"). */
function pageLinks(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/\b(?:href|src)\s*=\s*["']([^"'?#]+)/gi)) {
    if (!/^(?:[a-z][\w+.-]*:|\/\/|\/|#)/i.test(m[1].trim())) found.push(m[1].trim());
  }
  return found;
}

/**
 * Where a path of an answer points. Paths are meant relative to the project folder, but for a page in a subfolder
 * models often write them relative to the page ("style.css" for sklep1/style.css, "index.html" for the page
 * itself). Such a path is read relative to the page when, from the project folder, it names no file but, from
 * the page, it names the page itself or an existing file, or a new file that the page links that way.
 */
async function resolveAnswerPath(folder: vscode.Uri, doc: vscode.TextDocument, written: string, linked: Set<string>): Promise<vscode.Uri | undefined> {
  const fromRoot = resolveInside(folder, written);
  const pageDir = vscode.Uri.joinPath(doc.uri, '..');
  if (doc.uri.scheme !== 'file' || !isInside(folder, doc.uri) || pageDir.fsPath === folder.fsPath) return fromRoot;
  const clean = written.trim().replace(/^["'`]|["'`]$/g, '').replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || /^[a-z]:/i.test(clean)) return fromRoot;
  const joined = path.posix.normalize(`${relativePath(folder, pageDir)}/${clean}`);
  const fromPage = joined === '..' || joined.startsWith('../') ? undefined : resolveInside(folder, joined);
  if (!fromPage) return fromRoot;
  if (!fromRoot) return fromPage;
  if (fromPage.toString() === fromRoot.toString() || (await exists(fromRoot))) return fromRoot;
  if (fromPage.toString() === doc.uri.toString() || (await exists(fromPage))) return fromPage;
  return linked.has(fromPage.toString()) && !linked.has(fromRoot.toString()) ? fromPage : fromRoot;
}

export async function planChanges(
  answer: EnhancerAnswer,
  doc: vscode.TextDocument,
  original: string,
  folder: vscode.Uri,
): Promise<PlannedChanges> {
  const changes: FileChange[] = [];
  const refused: string[] = [];
  let wholeDocument = false;
  // Files the page links (as it is and as the answer writes it), resolved relative to the page.
  const pageDir = vscode.Uri.joinPath(doc.uri, '..');
  const linked = new Set<string>();
  for (const text of [doc.getText(), ...answer.files.map(f => f.content), answer.selection ?? '']) {
    for (const p of pageLinks(text)) linked.add(vscode.Uri.joinPath(pageDir, p).toString());
  }
  for (const file of answer.files) {
    const uri = await resolveAnswerPath(folder, doc, file.path, linked);
    if (!uri) {
      refused.push(file.path);
      continue;
    }
    const rel = relativePath(folder, uri);
    if (uri.toString() === doc.uri.toString()) wholeDocument = true;
    if (!(await exists(uri))) {
      changes.push({ uri, path: rel, label: `${rel} (new)`, kind: 'new', content: file.content.endsWith('\n') ? file.content : `${file.content}\n` });
      continue;
    }
    const before = await currentText(uri);
    if (before !== undefined && normalizeEol(before).trimEnd() === normalizeEol(file.content).trimEnd()) continue;
    // Keep the file's final newline as it was.
    const content = before?.endsWith('\n') && !file.content.endsWith('\n') ? `${file.content}\n` : file.content;
    changes.push({ uri, path: rel, label: `${rel} (overwrite)`, kind: 'overwrite', content });
  }
  // A whole-file block for the current file wins over a selection block.
  if (!wholeDocument && answer.selection !== undefined && normalizeEol(answer.selection) !== normalizeEol(original)) {
    const name = path.basename(doc.uri.fsPath);
    changes.unshift({ uri: doc.uri, path: name, label: `${name} (selection)`, kind: 'selection', content: answer.selection });
  }
  return { changes, refused };
}

// ---------- Applying at once, with Undo ----------

/** What a file held before and after an automatic change. `before` undefined: the file was created. */
export interface AppliedChange {
  uri: vscode.Uri;
  path: string;
  before: string | undefined;
  after: string;
  /** The file was saved by applyChanges() (it was not open), so it is saved again after Undo. */
  save: boolean;
}

/** Applies the changes like applyChanges() and records each file before and after, for undoApplied(). */
export async function applyWithUndo(changes: FileChange[], doc: vscode.TextDocument, selection: vscode.Range): Promise<AppliedChange[] | undefined> {
  const wasOpen = openInTabs();
  const before = new Map<string, string | undefined>();
  for (const c of changes) before.set(c.uri.toString(), c.kind === 'new' ? undefined : await currentText(c.uri));
  if (!(await applyChanges(changes, doc, selection))) return undefined;
  const applied: AppliedChange[] = [];
  for (const c of changes) {
    const key = c.uri.toString();
    if (applied.some(a => a.uri.toString() === key)) continue;
    applied.push({ uri: c.uri, path: c.path, before: before.get(key), after: (await currentText(c.uri)) ?? '', save: c.kind === 'overwrite' && !wasOpen.has(key) });
  }
  return applied;
}

/**
 * Deletes the files that were created and restores the others. A file the user changed since is kept as it is:
 * its path is returned.
 */
export async function undoApplied(applied: AppliedChange[]): Promise<string[]> {
  const kept: string[] = [];
  const save: vscode.Uri[] = [];
  const edit = new vscode.WorkspaceEdit();
  for (const a of applied) {
    const now = await currentText(a.uri);
    if (now === undefined) continue; // already deleted
    if (normalizeEol(now) !== normalizeEol(a.after)) {
      kept.push(a.path);
      continue;
    }
    if (a.before === undefined) {
      edit.deleteFile(a.uri, { ignoreIfNotExists: true });
      continue;
    }
    const target = await vscode.workspace.openTextDocument(a.uri);
    edit.replace(a.uri, new vscode.Range(target.positionAt(0), target.positionAt(target.getText().length)), a.before);
    if (a.save) save.push(a.uri);
  }
  if (!(await guardedEdit(() => vscode.workspace.applyEdit(edit)))) return applied.map(a => a.path);
  for (const uri of save) await vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString())?.save();
  return kept;
}

/** "created css/styl.css and changed index.html" */
export function describeChanges(changes: FileChange[]): string {
  const created = changes.filter(c => c.kind === 'new').map(c => c.path);
  const changed = [...new Set(changes.filter(c => c.kind !== 'new').map(c => c.path))];
  return [created.length ? `created ${created.join(', ')}` : '', changed.length ? `changed ${changed.join(', ')}` : ''].filter(Boolean).join(' and ');
}

// ---------- Review ----------

const SCHEME = 'workflow-enhancer';
export const CHANGES_TITLE = 'Workflow Enhancer: proposed changes';
const proposals = new Map<string, string>();
let round = 0;

/** Serves the proposed contents shown in the changes editor. */
export function registerProposalProvider(): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: uri => proposals.get(uri.toString()) ?? '' });
}

function proposal(kind: 'proposed' | 'empty', rel: string, text: string): vscode.Uri {
  const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${round}/${kind}/${rel}` });
  proposals.set(uri.toString(), text);
  return uri;
}

/** Closes the changes editor and forgets the proposals it showed. */
export async function closeChanges(): Promise<void> {
  // VS Code appends the file count to the title: "… (3 files)".
  const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.label.startsWith(CHANGES_TITLE));
  if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
  proposals.clear();
}

/** Shows every change side by side with the current content, in one editor (new files against an empty one). */
export async function showChanges(changes: FileChange[], doc: vscode.TextDocument, selection: vscode.Range): Promise<boolean> {
  await closeChanges();
  round++;
  const resources = changes.map(c => {
    let text = c.content;
    if (c.kind === 'selection') {
      const all = doc.getText();
      text = all.slice(0, doc.offsetAt(selection.start)) + c.content + all.slice(doc.offsetAt(selection.end));
    }
    const original = c.kind === 'new' ? proposal('empty', c.path, '') : c.uri;
    return [c.uri, original, proposal('proposed', c.path, text)];
  });
  try {
    await vscode.commands.executeCommand('vscode.changes', CHANGES_TITLE, resources);
    return true;
  } catch {
    return false; // Older VS Code without the changes editor: the notification still lists the files.
  }
}

/**
 * Files open in an editor tab. VS Code also keeps documents loaded that no tab shows (a stylesheet the page check
 * read, for example); those count as closed, so a change to them is saved.
 */
function openInTabs(): Set<string> {
  const open = new Set<string>();
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) if (tab.input instanceof vscode.TabInputText) open.add(tab.input.uri.toString());
  }
  return open;
}

/** Writes the changes. Overwritten files that were not open are saved; the current file is left for the user to save. */
export async function applyChanges(changes: FileChange[], doc: vscode.TextDocument, selection: vscode.Range): Promise<boolean> {
  const edit = new vscode.WorkspaceEdit();
  const wasOpen = openInTabs();
  for (const c of changes) {
    if (c.kind === 'selection') {
      edit.replace(doc.uri, selection, c.content);
    } else if (c.kind === 'new') {
      edit.createFile(c.uri, { overwrite: false, contents: new TextEncoder().encode(c.content) });
    } else {
      const target = await vscode.workspace.openTextDocument(c.uri);
      edit.replace(c.uri, new vscode.Range(new vscode.Position(0, 0), target.lineAt(target.lineCount - 1).range.end), c.content);
    }
  }
  if (!(await guardedEdit(() => vscode.workspace.applyEdit(edit)))) return false;
  // Files the user did not have open would otherwise stay modified only in memory.
  for (const c of changes) {
    if (c.kind !== 'overwrite' || wasOpen.has(c.uri.toString())) continue;
    const d = vscode.workspace.textDocuments.find(t => t.uri.toString() === c.uri.toString());
    if (d?.isDirty) await d.save();
  }
  return true;
}
