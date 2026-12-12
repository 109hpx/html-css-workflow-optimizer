import * as path from 'path';
import * as vscode from 'vscode';
import { guardedEdit } from '../config';
import { EnhancerAnswer } from './answerFormat';
import { relativePath, resolveInside } from './folderAccess';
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
export async function planChanges(
  answer: EnhancerAnswer,
  doc: vscode.TextDocument,
  original: string,
  folder: vscode.Uri,
): Promise<PlannedChanges> {
  const changes: FileChange[] = [];
  const refused: string[] = [];
  let wholeDocument = false;
  for (const file of answer.files) {
    const uri = resolveInside(folder, file.path);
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

/** Writes the changes. Overwritten files that were not open are saved; the current file is left for the user to save. */
export async function applyChanges(changes: FileChange[], doc: vscode.TextDocument, selection: vscode.Range): Promise<boolean> {
  const edit = new vscode.WorkspaceEdit();
  const wasOpen = new Set(vscode.workspace.textDocuments.map(d => d.uri.toString()));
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
