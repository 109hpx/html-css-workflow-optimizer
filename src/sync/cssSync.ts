import * as path from 'path';
import * as vscode from 'vscode';
import { errorMessage, guardedEdit, indentUnit, isApplyingEdit, isEnabled, isPageFile } from '../config';
import { recordError } from '../errorReport';
import {
  AttrValue, CSS_IDENT_SOURCE, attrOf, collectClasses, collectIds, cssSelectorClasses, escapeRegExp, isCssIdent, markupAttr, maskNonMarkup,
  stripCssComments,
} from './htmlParse';

const DEBOUNCE_MS = 1000;
const FALLBACK_CSS = ['styl.css', 'style.css'];
const MAX_SIBLING_FILES = 500;
const decoder = new TextDecoder();

export const exists = (uri: vscode.Uri): Thenable<boolean> => vscode.workspace.fs.stat(uri).then(() => true, () => false);
const parentOf = (uri: vscode.Uri): vscode.Uri => vscode.Uri.joinPath(uri, '..');
const openDocument = (uri: vscode.Uri): vscode.TextDocument | undefined =>
  vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());

function safeDecodeUri(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

export interface CssTarget {
  uri: vscode.Uri;
  /** False when the page links no local stylesheet and the file was guessed. */
  linked: boolean;
}

/** CSS files next to the page and in its css/ folder: names starting with "styl" first, then the newest. */
async function nearbyCss(dir: vscode.Uri): Promise<vscode.Uri[]> {
  const found: { uri: vscode.Uri; name: string; mtime: number }[] = [];
  for (const folder of [dir, vscode.Uri.joinPath(dir, 'css')]) {
    const entries = await vscode.workspace.fs.readDirectory(folder).then(e => e, () => [] as [string, vscode.FileType][]);
    for (const [name, type] of entries) {
      if (type !== vscode.FileType.File || !/\.css$/i.test(name)) continue;
      const uri = vscode.Uri.joinPath(folder, name);
      const mtime = await vscode.workspace.fs.stat(uri).then(s => s.mtime, () => 0);
      found.push({ uri, name, mtime });
    }
  }
  const styl = (n: string): number => Number(/^styl/i.test(n));
  return found.sort((a, b) => styl(b.name) - styl(a.name) || b.mtime - a.mtime).map(f => f.uri);
}

/** First local <link rel="stylesheet">; else styl.css / style.css, then another CSS file next to the page; else a new styl.css. */
export async function resolveCss(doc: vscode.TextDocument, masked: string): Promise<CssTarget> {
  const dir = parentOf(doc.uri);
  for (const [tag] of masked.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\bstylesheet\b/i.test(attrOf(tag, 'rel') ?? '')) continue;
    const href = attrOf(tag, 'href')?.trim().replace(/[?#].*$/, '');
    if (!href || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(href)) continue;
    if (!href.startsWith('/')) return { uri: vscode.Uri.joinPath(dir, safeDecodeUri(href)), linked: true };
    const root = vscode.workspace.getWorkspaceFolder(doc.uri);
    if (root) return { uri: vscode.Uri.joinPath(root.uri, safeDecodeUri(href)), linked: true };
  }
  for (const name of FALLBACK_CSS) {
    const uri = vscode.Uri.joinPath(dir, name);
    if (await exists(uri)) return { uri, linked: false };
  }
  const [nearby] = await nearbyCss(dir);
  return { uri: nearby ?? vscode.Uri.joinPath(dir, FALLBACK_CSS[0]), linked: false };
}

/** Where a <link> goes in a page: before </head>, else after <head> or <html>; undefined for fragments (included PHP parts). */
export function linkInsertion(doc: vscode.TextDocument, masked: string, tag: string): { at: vscode.Position; text: string } | undefined {
  const unit = indentUnit(doc);
  const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  const headClose = /<\/head\s*>/i.exec(masked);
  if (headClose) {
    const pos = doc.positionAt(headClose.index);
    const line = doc.lineAt(pos.line).text;
    if (line.slice(0, pos.character).trim() === '') {
      const indent = line.slice(0, pos.character);
      return { at: new vscode.Position(pos.line, 0), text: `${indent}${unit}${tag}${eol}` };
    }
    return { at: pos, text: tag };
  }
  const open = /<head\b[^>]*>/i.exec(masked) ?? /<html\b[^>]*>/i.exec(masked);
  if (!open) return undefined;
  const pos = doc.positionAt(open.index + open[0].length);
  const indent = /^\s*/.exec(doc.lineAt(pos.line).text)![0];
  return { at: pos, text: `${eol}${indent}${unit}${tag}` };
}

const separatorFor = (css: string): string => (css === '' || css.endsWith('\n\n') ? '' : css.endsWith('\n') ? '\n' : '\n\n');

/** Appends through a TextDocument so unsaved CSS edits, encoding and EOL style are preserved. */
export async function appendToCss(uri: vscode.Uri, addition: string): Promise<void> {
  if (!(await exists(uri))) {
    await vscode.workspace.fs.createDirectory(parentOf(uri));
    await vscode.workspace.fs.writeFile(uri, new Uint8Array());
  }
  const css = await vscode.workspace.openTextDocument(uri);
  const wasDirty = css.isDirty;
  const text = css.getText();
  const edit = new vscode.WorkspaceEdit();
  edit.insert(uri, css.positionAt(text.length), separatorFor(text) + addition);
  if ((await guardedEdit(() => vscode.workspace.applyEdit(edit))) && !wasDirty) await css.save();
}

/** Opens the CSS file and selects the first rule whose selector contains `selector` (e.g. "#id" or ".class"). */
async function revealRule(uri: vscode.Uri, selector: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  const m = new RegExp(`${escapeRegExp(selector)}(?![\\w-])[^{}]*\\{[^}]*\\}?`).exec(doc.getText());
  if (!m) return;
  const range = new vscode.Range(doc.positionAt(m.index), doc.positionAt(m.index + m[0].length));
  editor.selection = new vscode.Selection(range.start, range.end);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

export class CssSync implements vscode.Disposable {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly notified = new Set<string>();
  /** Pages already asked about a missing <link>, so the question comes once per session. */
  private readonly linkOffered = new Set<string>();
  private readonly subscriptions: vscode.Disposable[];
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly log: vscode.LogOutputChannel) {
    this.subscriptions = [
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.contentChanges.length && isPageFile(e.document) && !isApplyingEdit()) this.schedule(e.document);
      }),
      vscode.workspace.onDidSaveTextDocument(d => {
        if (isPageFile(d)) void this.run(d, true);
      }),
      vscode.workspace.onDidCloseTextDocument(d => this.cancel(d)),
    ];
  }

  dispose(): void {
    this.timers.forEach(t => clearTimeout(t));
    this.timers.clear();
    this.subscriptions.forEach(s => s.dispose());
  }

  /** Full sync (selectors + orphan check); serialized so concurrent runs never append duplicates. */
  run(doc: vscode.TextDocument, full: boolean): Promise<void> {
    if (full) this.cancel(doc);
    this.queue = this.queue
      .then(() => this.sync(doc, full))
      .catch(err => {
        recordError('CSS sync', err, doc);
        this.log.error(`CSS sync failed for ${doc.uri.toString(true)}: ${errorMessage(err)}`);
      });
    return this.queue;
  }

  private schedule(doc: vscode.TextDocument): void {
    if (!isEnabled(doc)) return;
    this.cancel(doc);
    const key = doc.uri.toString();
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      void this.run(doc, false);
    }, DEBOUNCE_MS));
  }

  private cancel(doc: vscode.TextDocument): void {
    const key = doc.uri.toString();
    const timer = this.timers.get(key);
    if (timer) clearTimeout(timer);
    this.timers.delete(key);
  }

  private async sync(doc: vscode.TextDocument, full: boolean): Promise<void> {
    if (doc.isClosed || !isEnabled(doc)) return;
    const text = doc.getText();
    const masked = maskNonMarkup(text);

    // While typing, skip attribute values under a cursor so partial names are not appended.
    const cursors = full ? [] : vscode.window.visibleTextEditors
      .filter(e => e.document === doc)
      .flatMap(e => e.selections.map(s => doc.offsetAt(s.active)));
    const settled = (a: AttrValue): boolean => !cursors.some(o => o >= a.start && o <= a.end);

    // Includes HTML written in PHP strings; markup inside PHP blocks is skipped (class="<?= $c ?>").
    const ids = new Set(markupAttr(text, 'id').filter(settled).map(a => a.value.trim()).filter(isCssIdent));
    const classes = new Set(markupAttr(text, 'class').filter(settled).flatMap(a => a.value.split(/\s+/)).filter(isCssIdent));
    if (!ids.size && !classes.size && !full) return;

    const { uri: cssUri, linked } = await resolveCss(doc, masked);
    const cssExists = await exists(cssUri);
    const css = cssExists ? stripCssComments((await vscode.workspace.openTextDocument(cssUri)).getText()) : '';

    const missing = [
      ...[...ids].filter(id => !new RegExp(`#${escapeRegExp(id)}\\s*\\{`).test(css)).map(id => `#${id}{\n\n}\n`),
      // Spec: a class counts as present when "\.?<class>\s*\{" matches; "#" and identifier chars must not precede it.
      ...[...classes].filter(c => !new RegExp(`(?<![\\w\\u00A0-\\uFFFF#-])\\.?${escapeRegExp(c)}\\s*\\{`).test(css)).map(c => `.${c}{\n\n}\n`),
    ];
    if (missing.length) await appendToCss(cssUri, missing.join('\n'));
    if (full && cssExists) await this.reportOrphans(doc, cssUri, css);
    if (full && !linked && (missing.length || cssExists)) this.offerLink(doc, cssUri);
  }

  /** The rules went to a stylesheet the page does not link, so they would not style it: offer to add the <link>. */
  private offerLink(doc: vscode.TextDocument, cssUri: vscode.Uri): void {
    const key = doc.uri.toString();
    if (this.linkOffered.has(key)) return;
    const href = path.posix.relative(path.posix.dirname(doc.uri.path), cssUri.path);
    const tag = `<link rel="stylesheet" href="${href}">`;
    if (!linkInsertion(doc, maskNonMarkup(doc.getText()), tag)) return;
    this.linkOffered.add(key);
    const page = path.posix.basename(doc.uri.path);
    void vscode.window
      .showInformationMessage(`${page} does not link ${href}, so its rules do not style the page. Add ${tag} to ${page}?`, 'Add Link')
      .then(async choice => {
        if (choice !== 'Add Link' || doc.isClosed) return;
        const masked = maskNonMarkup(doc.getText());
        if ((await resolveCss(doc, masked)).linked) return;
        const insertion = linkInsertion(doc, masked, tag);
        if (!insertion) return;
        const wasDirty = doc.isDirty;
        const edit = new vscode.WorkspaceEdit();
        edit.insert(doc.uri, insertion.at, insertion.text);
        if ((await guardedEdit(() => vscode.workspace.applyEdit(edit))) && !wasDirty) await doc.save();
      })
      .then(undefined, err => {
        recordError('Adding the stylesheet link', err, doc);
        this.log.error(`Adding the stylesheet link failed: ${errorMessage(err)}`);
      });
  }

  private async reportOrphans(doc: vscode.TextDocument, cssUri: vscode.Uri, css: string): Promise<void> {
    const cssIds = new Set([...css.matchAll(new RegExp(`#(${CSS_IDENT_SOURCE})\\s*\\{`, 'g'))].map(m => m[1]));
    const cssClasses = cssSelectorClasses(css);
    if (!cssIds.size && !cssClasses.size) return;
    const used = await this.siblingHtmlSelectors(doc);
    const orphans = [
      ...[...cssIds].filter(id => !used.ids.has(id)).map(id => ({ selector: `#${id}`, kind: 'id' })),
      ...[...cssClasses].filter(c => !used.classes.has(c)).map(c => ({ selector: `.${c}`, kind: 'class' })),
    ];
    for (const { selector, kind } of orphans) {
      const key = `${cssUri.toString()}|${selector}`;
      if (this.notified.has(key)) continue;
      this.notified.add(key);
      void vscode.window
        .showInformationMessage(`Element in CSS file with ${kind} ${selector} does not exist anymore, do you want to remove it`, 'OK')
        .then(choice => (choice === 'OK' ? revealRule(cssUri, selector) : undefined))
        .then(undefined, err => this.log.error(errorMessage(err)));
    }
  }

  /** Ids and classes from this document plus sibling HTML and PHP files, which may share the same stylesheet. */
  private async siblingHtmlSelectors(doc: vscode.TextDocument): Promise<{ ids: Set<string>; classes: Set<string> }> {
    const ids = collectIds(doc.getText());
    const classes = collectClasses(doc.getText());
    const dir = parentOf(doc.uri);
    const entries = await vscode.workspace.fs.readDirectory(dir).then(e => e, () => [] as [string, vscode.FileType][]);
    for (const [name, type] of entries.slice(0, MAX_SIBLING_FILES)) {
      if (type !== vscode.FileType.File || !/\.(?:html?|php)$/i.test(name)) continue;
      const uri = vscode.Uri.joinPath(dir, name);
      if (uri.toString() === doc.uri.toString()) continue;
      const text = openDocument(uri)?.getText()
        ?? decoder.decode(await vscode.workspace.fs.readFile(uri).then(b => b, () => new Uint8Array()));
      collectIds(text).forEach(id => ids.add(id));
      collectClasses(text).forEach(c => classes.add(c));
    }
    return { ids, classes };
  }
}
