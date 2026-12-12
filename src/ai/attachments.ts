import * as path from 'path';
import { pathToFileURL } from 'url';
import * as vscode from 'vscode';
import { errorMessage } from '../config';

/** Files attached to Workflow Enhancer requests; kept until removed or until VS Code is closed. */
let attached: vscode.Uri[] = [];
const changed = new vscode.EventEmitter<void>();
export const onDidChangeAttachments = changed.event;
export const attachments = (): readonly vscode.Uri[] => attached;
export const attachmentName = (uri: vscode.Uri): string => path.basename(uri.fsPath);

export const ATTACHMENT_FILTERS: Record<string, string[]> = {
  'Documents and code': ['pdf', 'txt', 'md', 'html', 'htm', 'php', 'sql', 'css', 'scss', 'js', 'ts', 'json', 'csv', 'xml', 'svg'],
  'All files': ['*'],
};

export function attach(uris: readonly vscode.Uri[]): void {
  const known = new Set(attached.map(u => u.toString()));
  attached = [...attached, ...uris.filter(u => !known.has(u.toString()))];
  changed.fire();
}

export function detach(uri?: vscode.Uri): void {
  attached = uri ? attached.filter(u => u.toString() !== uri.toString()) : [];
  changed.fire();
}

// ---------- Reading ----------

/** tsc turns import() into require(), which cannot load the ES module build of PDF.js. */
const importModule = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
let pdfjs: Promise<any> | undefined;

function loadPdfJs(): Promise<any> {
  pdfjs ??= (async () => {
    const dir = path.join(__dirname, '..', 'vendor', 'pdfjs');
    const lib = await importModule(pathToFileURL(path.join(dir, 'pdf.min.mjs')).href);
    lib.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(dir, 'pdf.worker.min.mjs')).href;
    return lib;
  })().catch(err => {
    pdfjs = undefined;
    throw err;
  });
  return pdfjs;
}

/** The text of a PDF, page by page, until `maxChars` is reached. Scanned pages (images only) have no text. */
export async function pdfText(data: Uint8Array, maxChars: number): Promise<string> {
  const lib = await loadPdfJs();
  // PDF.js takes over (detaches) the buffer it is given, so pass a copy.
  const task = lib.getDocument({ data: new Uint8Array(data), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    let length = 0;
    for (let i = 1; i <= doc.numPages && length < maxChars; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((item: { str?: string; hasEOL?: boolean }) => (item.str ?? '') + (item.hasEOL ? '\n' : ''))
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .trim();
      page.cleanup();
      if (text) {
        pages.push(`[page ${i}]\n${text}`);
        length += text.length;
      }
    }
    return pages.join('\n\n');
  } finally {
    await task.destroy();
  }
}

/** `limit`: the maxChars a PDF was read with (Infinity for text files, which are always read whole). */
const cache = new Map<string, { mtime: number; limit: number; text: string }>();

/** Text of an attachment: PDFs are converted, text files are read as UTF-8, other binary files are refused. */
export async function attachmentText(uri: vscode.Uri, maxChars: number): Promise<string> {
  const stat = await vscode.workspace.fs.stat(uri);
  const key = uri.toString();
  const hit = cache.get(key);
  if (hit && hit.mtime === stat.mtime && hit.limit >= maxChars) return hit.text;
  const data = await vscode.workspace.fs.readFile(uri);
  let text: string;
  let limit = Infinity;
  if (/\.pdf$/i.test(uri.fsPath) || Buffer.from(data.subarray(0, 5)).toString('latin1') === '%PDF-') {
    try {
      text = await pdfText(data, maxChars);
      limit = maxChars;
    } catch (err) {
      throw new Error(`Could not read the PDF "${attachmentName(uri)}": ${errorMessage(err)}`);
    }
    if (!text.trim()) throw new Error(`"${attachmentName(uri)}" has no text layer (scanned pages are images).`);
  } else {
    if (data.subarray(0, 8000).includes(0)) throw new Error(`"${attachmentName(uri)}" is not a text or PDF file.`);
    text = new TextDecoder('utf-8').decode(data);
  }
  cache.set(key, { mtime: stat.mtime, limit, text });
  return text;
}

export function disposeAttachments(): vscode.Disposable {
  return changed;
}

// ---------- Commands ----------

async function addAttachments(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: false,
    filters: ATTACHMENT_FILTERS,
    openLabel: 'Attach',
    title: 'Attach files to Workflow Enhancer',
  });
  if (picked?.length) attach(picked);
}

/** Adds files, or lists the attached ones so they can be removed. */
export async function manageAttachments(): Promise<void> {
  if (!attached.length) return addAttachments();
  const items: (vscode.QuickPickItem & { run?: () => unknown })[] = [
    { label: '$(add) Attach more files…', run: addAttachments },
    { label: '$(trash) Remove all', run: () => detach() },
    { label: 'Attached until removed or until VS Code is closed', kind: vscode.QuickPickItemKind.Separator },
    ...attached.map(uri => ({ label: `$(close) ${attachmentName(uri)}`, description: path.dirname(uri.fsPath), run: () => detach(uri) })),
  ];
  const picked = await vscode.window.showQuickPick(items, { title: 'Workflow Enhancer: Attachments', placeHolder: 'Pick a file to remove it' });
  await picked?.run?.();
}

/** From the Command Palette, the Enhancer menu, or the Explorer context menu (`target`, `targets`: the selected files). */
export async function attachFilesCommand(target?: unknown, targets?: unknown): Promise<void> {
  const uris = Array.isArray(targets) && targets.every(t => t instanceof vscode.Uri)
    ? (targets as vscode.Uri[])
    : target instanceof vscode.Uri ? [target] : undefined;
  if (!uris) return manageAttachments();
  attach(uris);
  void vscode.window.showInformationMessage(
    `Attached ${uris.map(attachmentName).join(', ')}. Workflow Enhancer sends attachments with every request until you remove them or close VS Code.`,
  );
}
