import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { guardedEdit, indentUnit, isEnabled, isMarkupLanguage, settings } from '../config';
import { checkFormsAndPhp } from './formRules';
import { checkScript } from './jsRules';
import { FixPlan, PageContext, PageNames, PageProblem, TextChange, checkPage, fileRefs, pageNames, resolveRef } from './pageRules';

export const PAGE_CHECK_SOURCE = 'Workflow Optimizer';
const FIX_COMMAND = 'workflowOptimizer.applyPageFix';
const APPEND_COMMAND = 'workflowOptimizer.appendToFile';
const PAGE_FILE = /\.(?:html?|php)$/i;
const MAX_PAGES_SCANNED = 40;
const isJs = (languageId: string): boolean => languageId === 'javascript';
const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Text of a local file: an open editor's (unsaved) text first, else the disk. */
export function readLocalFile(absPath: string): string | undefined {
  const open = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && samePath(d.uri.fsPath, absPath));
  if (open) return open.getText();
  try {
    return fs.readFileSync(absPath, 'utf8');
  } catch {
    return undefined;
  }
}

export interface ScriptPages extends PageNames {
  /** Names of the pages that load the script. */
  pages: string[];
}

/** Pages next to a script file (its folder and the two above) that load it, and the ids and classes they offer. */
export function pagesLoadingScript(jsPath: string): ScriptPages {
  const dirs = [...new Set([path.dirname(jsPath), path.dirname(path.dirname(jsPath)), path.dirname(path.dirname(path.dirname(jsPath)))])];
  const found: { name: string; names: PageNames }[] = [];
  let scanned = 0;
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir).filter(n => PAGE_FILE.test(n));
    } catch {
      continue;
    }
    for (const name of entries) {
      if (++scanned > MAX_PAGES_SCANNED) break;
      const file = path.join(dir, name);
      const text = readLocalFile(file);
      if (text === undefined) continue;
      const loads = fileRefs(text).some(r => r.kind === 'script' && samePath(resolveRef(r.value, dir) ?? '', jsPath));
      if (loads) found.push({ name, names: pageNames(text, /\.php$/i.test(name) ? 'php' : 'html') });
    }
  }
  if (!found.length || found.some(f => !f.names.ids)) return { pages: found.map(f => f.name) };
  const ids = new Map<string, string>();
  const classes = new Set<string>();
  for (const f of found) {
    f.names.ids!.forEach((tag, id) => ids.set(id, tag));
    f.names.classes!.forEach(c => classes.add(c));
  }
  return { pages: found.map(f => f.name), ids, classes };
}

/** Problems of a JavaScript file, with the ids and classes of the pages that load it. */
function checkJsFile(doc: vscode.TextDocument): PageProblem[] {
  const text = doc.getText();
  const pages = doc.uri.scheme === 'file' ? pagesLoadingScript(doc.uri.fsPath) : { pages: [] };
  const jsx = /(?:return|=>)\s*\(?\s*<[A-Za-z]/.test(text);
  return checkScript(text, 0, { ids: pages.ids, classes: pages.classes, pageName: pages.pages.join(', ') || 'the page', jsx });
}
const CHECK_DELAY_MS = 400;

/** Snippet text as plain text: placeholders keep their default text. */
const plainSnippet = (text: string): string =>
  text.replace(/\$\{\d+:([^}]*)\}|\$\d+/g, (_m, def?: string) => def ?? '').replace(/\\([$}\\])/g, '$1');

/** Page, form and PHP problems of an HTML or PHP page. */
function checkMarkup(text: string, ctx: PageContext): PageProblem[] {
  return [...checkPage(text, ctx), ...checkFormsAndPhp(text, ctx)].sort((a, b) => a.start - b.start);
}

function pageContext(doc: vscode.TextDocument): PageContext {
  return contextFor(doc.uri, doc.languageId, doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n', indentUnit(doc));
}

function contextFor(uri: vscode.Uri, languageId: string, eol: string, indent: string): PageContext {
  const dir = uri.scheme === 'file' ? path.dirname(uri.fsPath) : undefined;
  const listings = new Map<string, string[]>();
  return {
    languageId,
    file: uri.scheme === 'file' ? uri.fsPath : undefined,
    eol,
    indentUnit: indent,
    resolve: ref => (dir ? resolveRef(ref, dir) : undefined),
    exists: abs => fs.existsSync(abs),
    readFile: readLocalFile,
    siblings: absDir => {
      let names = listings.get(absDir);
      if (!names) {
        try {
          names = fs.readdirSync(absDir);
        } catch {
          names = [];
        }
        listings.set(absDir, names);
      }
      return names;
    },
  };
}

export interface PageReport {
  uri: vscode.Uri;
  errors: number;
  warnings: number;
}

/** Checks every HTML and PHP page of the workspace (open ones as edited), whatever the page check setting says. */
export async function checkWorkspacePages(): Promise<PageReport[]> {
  const uris = (vscode.workspace.workspaceFolders?.length
    ? await vscode.workspace.findFiles('**/*.{html,htm,php,js}', '**/{node_modules,vendor,.git}/**', 500)
    : vscode.workspace.textDocuments.filter(d => (isMarkupLanguage(d.languageId) || isJs(d.languageId)) && d.uri.scheme === 'file').map(d => d.uri)
  ).filter(u => !/\.min\.js$/i.test(u.path));
  const reports: PageReport[] = [];
  for (const uri of uris) {
    const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    let text: string;
    try {
      text = open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      continue;
    }
    const languageId = open?.languageId ?? (/\.php$/i.test(uri.path) ? 'php' : /\.js$/i.test(uri.path) ? 'javascript' : 'html');
    const problems = isJs(languageId)
      ? checkScript(text, 0, { ...pagesLoadingScript(uri.fsPath), pageName: 'the page' })
      : checkMarkup(text, contextFor(uri, languageId, text.includes('\r\n') ? '\r\n' : '\n', '    '));
    const errors = problems.filter(p => p.severity === 'error').length;
    reports.push({ uri, errors, warnings: problems.length - errors });
  }
  return reports.sort((a, b) => a.uri.path.localeCompare(b.uri.path));
}

/**
 * Reports common page mistakes (structure, missing files, duplicate ids, unclosed tags) in the Problems panel and
 * offers a quick fix (Ctrl+.) for each one.
 */
export class PageCheck implements vscode.Disposable, vscode.CodeActionProvider {
  private readonly collection = vscode.languages.createDiagnosticCollection('workflowOptimizer');
  private readonly results = new Map<string, { version: number; problems: PageProblem[] }>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly disposables: vscode.Disposable[];

  constructor() {
    // Missing-file problems depend on the disk: any created, deleted or renamed file re-checks the open pages.
    const watcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
    this.disposables = [
      this.collection,
      watcher,
      watcher.onDidCreate(() => this.refreshSoon()),
      watcher.onDidDelete(() => this.refreshSoon()),
      vscode.workspace.onDidCreateFiles(() => this.refreshSoon()),
      vscode.workspace.onDidDeleteFiles(() => this.refreshSoon()),
      vscode.workspace.onDidRenameFiles(() => this.refreshSoon()),
      vscode.languages.registerCodeActionsProvider([{ language: 'html' }, { language: 'php' }, { language: 'javascript' }], this, {
        providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
      }),
      vscode.commands.registerCommand(FIX_COMMAND, (uri: string, version: number, changes: TextChange[]) =>
        this.applyFix(uri, version, changes),
      ),
      vscode.commands.registerCommand(APPEND_COMMAND, (file: string, snippet: string) => appendSnippet(file, snippet)),
      vscode.workspace.onDidOpenTextDocument(doc => this.schedule(doc, 0)),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (!e.contentChanges.length) return;
        this.schedule(e.document, CHECK_DELAY_MS);
        // Pages and their scripts depend on each other (ids, functions): re-check the others too.
        if (isJs(e.document.languageId) || isMarkupLanguage(e.document.languageId)) this.refreshSoon(CHECK_DELAY_MS + 400);
      }),
      vscode.workspace.onDidCloseTextDocument(doc => this.forget(doc.uri)),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('workflowOptimizer')) this.refreshAll();
      }),
    ];
    this.refreshAll();
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    vscode.Disposable.from(...this.disposables).dispose();
  }

  provideCodeActions(doc: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const ours = context.diagnostics.filter(d => d.source === PAGE_CHECK_SOURCE);
    if (!ours.length || !this.active(doc)) return [];
    const problems = this.problems(doc);
    const actions: vscode.CodeAction[] = [];
    for (const diagnostic of ours) {
      const problem = problems.find(p => p.code === diagnostic.code && this.range(doc, p).isEqual(diagnostic.range));
      for (const fix of problem?.fixes ?? []) actions.push(this.action(doc, diagnostic, fix));
    }
    return actions;
  }

  private action(doc: vscode.TextDocument, diagnostic: vscode.Diagnostic, fix: FixPlan): vscode.CodeAction {
    const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
    action.diagnostics = [diagnostic];
    action.isPreferred = fix.preferred;
    if (fix.createFile) {
      const edit = new vscode.WorkspaceEdit();
      const uri = vscode.Uri.file(fix.createFile);
      edit.createFile(uri, { ignoreIfExists: true });
      if (fix.fileContent) {
        edit.insert(uri, new vscode.Position(0, 0), fix.fileContent);
        action.command = { command: 'vscode.open', title: fix.title, arguments: [uri] };
      }
      action.edit = edit;
    } else if (fix.appendToFile) {
      action.command = { command: APPEND_COMMAND, title: fix.title, arguments: [fix.appendToFile.path, fix.appendToFile.snippet] };
    } else {
      // Applied by a command so the edit is guarded (tag and template features ignore it) and snippets get Tab stops.
      action.command = { command: FIX_COMMAND, title: fix.title, arguments: [doc.uri.toString(), doc.version, fix.changes ?? []] };
    }
    return action;
  }

  private async applyFix(uri: string, version: number, changes: TextChange[]): Promise<void> {
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri);
    if (!doc || doc.version !== version || !changes.length) return;
    const range = (c: TextChange): vscode.Range => new vscode.Range(doc.positionAt(c.start), doc.positionAt(c.end));
    const editor = vscode.window.visibleTextEditors.find(e => e.document === doc);
    const [first] = changes;
    if (editor && changes.length === 1 && first.snippet) {
      if (vscode.window.activeTextEditor !== editor) await vscode.window.showTextDocument(doc, editor.viewColumn);
      await guardedEdit(() =>
        editor.insertSnippet(new vscode.SnippetString(first.text), range(first), {
          undoStopBefore: true,
          undoStopAfter: true,
          keepWhitespace: true,
        }),
      );
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    for (const c of changes) edit.replace(doc.uri, range(c), c.snippet ? plainSnippet(c.text) : c.text);
    await guardedEdit(() => vscode.workspace.applyEdit(edit));
  }

  private active(doc: vscode.TextDocument): boolean {
    return (isMarkupLanguage(doc.languageId) || isJs(doc.languageId)) && doc.uri.scheme !== 'git' && isEnabled(doc) && settings(doc).enablePageCheck;
  }

  private range(doc: vscode.TextDocument, p: PageProblem): vscode.Range {
    return new vscode.Range(doc.positionAt(p.start), doc.positionAt(p.end));
  }

  private problems(doc: vscode.TextDocument): PageProblem[] {
    const key = doc.uri.toString();
    const cached = this.results.get(key);
    if (cached && cached.version === doc.version) return cached.problems;
    const problems = isJs(doc.languageId) ? checkJsFile(doc) : checkMarkup(doc.getText(), pageContext(doc));
    this.results.set(key, { version: doc.version, problems });
    return problems;
  }

  private check(doc: vscode.TextDocument): void {
    if (doc.isClosed) return;
    if (!this.active(doc)) {
      this.forget(doc.uri);
      return;
    }
    this.results.delete(doc.uri.toString());
    const diagnostics = this.problems(doc).map(p => {
      const severity = p.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
      const d = new vscode.Diagnostic(this.range(doc, p), p.message, severity);
      d.source = PAGE_CHECK_SOURCE;
      d.code = p.code;
      return d;
    });
    this.collection.set(doc.uri, diagnostics);
  }

  private schedule(doc: vscode.TextDocument, delay: number): void {
    const key = doc.uri.toString();
    clearTimeout(this.timers.get(key));
    if (!isMarkupLanguage(doc.languageId) && !isJs(doc.languageId)) {
      this.forget(doc.uri);
      return;
    }
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.check(doc);
      }, delay),
    );
  }

  private forget(uri: vscode.Uri): void {
    const key = uri.toString();
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.results.delete(key);
    this.collection.delete(uri);
  }

  private refreshAll(): void {
    for (const doc of vscode.workspace.textDocuments) this.check(doc);
  }

  private refreshSoon(delay = 300): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      this.refreshAll();
    }, delay);
  }
}

/** Adds a snippet (a new function) at the end of a file and shows it with the cursor inside. */
async function appendSnippet(file: string, snippet: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const editor = await vscode.window.showTextDocument(doc);
  const text = doc.getText();
  const gap = !text.trim() ? '' : text.endsWith('\n') ? (text.endsWith('\n\n') || text.endsWith('\r\n\r\n') ? '' : '\n') : '\n\n';
  const end = doc.positionAt(text.length);
  // The gap is only line breaks: nothing to escape for the snippet.
  await guardedEdit(() => editor.insertSnippet(new vscode.SnippetString(gap + snippet), end, { undoStopBefore: true, undoStopAfter: true }));
}
