import * as path from 'path';
import * as vscode from 'vscode';
import { errorMessage } from '../config';
import { SELECTION_END, SELECTION_START } from './answerFormat';
import { attachmentName, attachmentText, attachments } from './attachments';
import { isInside, relativePath } from './folderAccess';

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.vscode', 'out', 'dist', 'build', '.next', '.cache', 'coverage', 'vendor']);
const TEXT_EXT = /\.(html?|php|phtml|inc|sql|css|scss|less|js|mjs|cjs|ts|json|md|txt|csv|svg|xml)$/i;
const PAGE_EXT = /\.(html?|php|phtml)$/i;
const MAX_TREE_ENTRIES = 300;
const MAX_TREE_DEPTH = 6;

/** Files of the folder (relative paths, sorted), skipping dependency and build folders. */
export async function listFolder(folder: vscode.Uri): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: vscode.Uri, depth: number): Promise<void> => {
    if (out.length >= MAX_TREE_ENTRIES || depth > MAX_TREE_DEPTH) return;
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      return;
    }
    entries.sort(([a, at], [b, bt]) => Number(bt === vscode.FileType.Directory) - Number(at === vscode.FileType.Directory) || a.localeCompare(b));
    for (const [name, type] of entries) {
      if (out.length >= MAX_TREE_ENTRIES) return;
      const uri = vscode.Uri.joinPath(dir, name);
      if (type & vscode.FileType.Directory) {
        if (!SKIP_DIRS.has(name) && !name.startsWith('.')) await walk(uri, depth + 1);
      } else if (type & vscode.FileType.File) {
        out.push(relativePath(folder, uri));
      }
    }
  };
  await walk(folder, 0);
  return out;
}

/** Text of a file, from the open editor when there is one (unsaved changes included). */
async function readText(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
  if (open) return open.getText();
  try {
    const data = await vscode.workspace.fs.readFile(uri);
    return data.subarray(0, 8000).includes(0) ? undefined : new TextDecoder('utf-8').decode(data);
  } catch {
    return undefined;
  }
}

/** Stylesheets and scripts an HTML or PHP page links, files a PHP page includes, and files a stylesheet imports (local paths only). */
export function linkedPaths(text: string, languageId: string): string[] {
  const found: string[] = [];
  const add = (p: string): void => {
    const clean = p.trim().split(/[?#]/)[0];
    if (clean && !/^(?:[a-z][\w+.-]*:|\/\/|data:)/i.test(clean)) found.push(clean);
  };
  if (languageId === 'html' || languageId === 'php') {
    for (const m of text.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi)) if (/stylesheet/i.test(m[0])) add(m[1]);
    for (const m of text.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) add(m[1]);
  }
  if (languageId === 'php') {
    for (const m of text.matchAll(/\b(?:include|require)(?:_once)?\s*\(?\s*["']([^"'$]+)["']/gi)) add(m[1]);
  } else if (/css|scss|less/.test(languageId)) {
    for (const m of text.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)/gi)) add(m[1]);
  }
  return found;
}

/** Cuts `text` to `max` characters, keeping the part around `focus` (an offset) when given. */
function clip(text: string, max: number, focus = 0): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  const start = Math.max(0, Math.min(focus - Math.floor(max / 2), text.length - max));
  return `${start > 0 ? '[…]\n' : ''}${text.slice(start, start + max)}${start + max < text.length ? '\n[…truncated]' : ''}`;
}

export interface ProjectContext {
  /** Text appended to the request. */
  text: string;
  /** Problems worth telling the user about (unreadable attachments). */
  warnings: string[];
}

/**
 * Builds the context sent with a Workflow Enhancer request, within `budget` characters:
 * the folder's file list, the current file with the selection marked, the attachments, then files the current
 * file links (or that link it), then other text files of the same folder.
 */
export async function buildContext(
  doc: vscode.TextDocument,
  selection: vscode.Range,
  folder: vscode.Uri | undefined,
  budget: number,
): Promise<ProjectContext> {
  const parts: string[] = [];
  const warnings: string[] = [];
  let left = budget;
  const push = (header: string, body: string): void => {
    const block = `--- ${header} ---\n${body}\n`;
    parts.push(block);
    left -= block.length;
  };

  let tree: string[] = [];
  if (folder) {
    tree = await listFolder(folder);
    const listing = clip(tree.join('\n'), Math.min(3000, Math.floor(budget * 0.15)));
    push(`PROJECT FILES (folder "${path.basename(folder.fsPath)}", paths relative to it)`, listing || '(empty)');

    const text = doc.getText();
    const start = doc.offsetAt(selection.start);
    const end = doc.offsetAt(selection.end);
    const marked = `${text.slice(0, start)}${SELECTION_START}${text.slice(start, end)}${SELECTION_END}${text.slice(end)}`;
    const name = isInside(folder, doc.uri) ? relativePath(folder, doc.uri) : path.basename(doc.uri.fsPath);
    push(`CURRENT FILE: ${name} (the selection is marked with ${SELECTION_START} and ${SELECTION_END})`, clip(marked, Math.floor(budget * 0.4), start));
  }

  for (const uri of attachments()) {
    if (left < 200) {
      warnings.push(`"${attachmentName(uri)}" was left out: Context Limit reached.`);
      continue;
    }
    try {
      const text = await attachmentText(uri, left);
      push(`ATTACHMENT: ${attachmentName(uri)}`, clip(text, left - 100));
    } catch (err) {
      warnings.push(errorMessage(err));
    }
  }

  if (folder && left > 200) {
    const seen = new Set<string>([doc.uri.toString()]);
    const docDir = vscode.Uri.joinPath(doc.uri, '..');
    const candidates: vscode.Uri[] = [];
    for (const p of linkedPaths(doc.getText(), doc.languageId)) candidates.push(vscode.Uri.joinPath(docDir, p));
    // A stylesheet, script or included PHP file: the pages that use it.
    if (doc.languageId !== 'html') {
      const base = path.basename(doc.uri.fsPath);
      for (const rel of tree.filter(t => PAGE_EXT.test(t)).slice(0, 20)) {
        const uri = vscode.Uri.joinPath(folder, rel);
        if ((await readText(uri))?.includes(base)) candidates.push(uri);
      }
    }
    // Then other text files, nearest to the current file first.
    const docRel = isInside(folder, doc.uri) ? path.posix.dirname(relativePath(folder, doc.uri)) : '';
    const others = tree
      .filter(t => TEXT_EXT.test(t))
      .sort((a, b) => Number(path.posix.dirname(b) === docRel) - Number(path.posix.dirname(a) === docRel) || a.split('/').length - b.split('/').length);
    for (const rel of others) candidates.push(vscode.Uri.joinPath(folder, rel));

    for (const uri of candidates) {
      if (left < 200) break;
      if (seen.has(uri.toString()) || !isInside(folder, uri)) continue;
      seen.add(uri.toString());
      const text = await readText(uri);
      if (text === undefined) continue;
      push(`FILE: ${relativePath(folder, uri)}`, clip(text, left - 100));
    }
  }

  return { text: parts.join('\n'), warnings };
}
