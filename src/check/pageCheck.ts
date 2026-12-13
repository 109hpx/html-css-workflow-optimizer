import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { guardedEdit, indentUnit, isEnabled, isMarkupLanguage, settings } from '../config';
import { Schema, parseSchema } from '../sql/sqlText';
import { checkCss } from './cssRules';
import { checkFormsAndPhp } from './formRules';
import { checkHtml } from './htmlRules';
import { checkScript } from './jsRules';
import { FixPlan, PageContext, PageNames, PageProblem, TextChange, checkPage, fileRefs, pageNames, resolveRef } from './pageRules';
import { checkPhp, includedPaths } from './phpRules';
import { checkSql } from './sqlRules';

export const PAGE_CHECK_SOURCE = 'Workflow Optimizer';
const FIX_COMMAND = 'workflowOptimizer.applyPageFix';
const APPEND_COMMAND = 'workflowOptimizer.appendToFile';
const FIX_ALL_COMMAND = 'workflowOptimizer.fixAllInFile';
const NO_PROBLEMS_COMMAND = 'workflowOptimizer.noProblemsFound';
const FIX_ALL_KIND = vscode.CodeActionKind.SourceFixAll.append('workflowOptimizer');
const MAX_FIX_PASSES = 5;
const PAGE_FILE = /\.(?:html?|php)$/i;
const MAX_PAGES_SCANNED = 40;
const isJs = (languageId: string): boolean => languageId === 'javascript';
const isCss = (languageId: string): boolean => languageId === 'css';
const isSql = (languageId: string): boolean => languageId === 'sql' || languageId === 'mysql';
/** Languages the check reads: pages, scripts, stylesheets and SQL. */
export const isCheckedLanguage = (languageId: string): boolean => isMarkupLanguage(languageId) || isJs(languageId) || isCss(languageId) || isSql(languageId);
const SQL_FILE = /\.sql$/i;
const MAX_SQL_FILES = 20;
const MAX_SQL_BYTES = 4 * 1024 * 1024;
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

/** A file's folder and the two above it. */
const nearDirs = (file: string): string[] => [...new Set([path.dirname(file), path.dirname(path.dirname(file)), path.dirname(path.dirname(path.dirname(file)))])];

/** Pages next to a script file (its folder and the two above) that load it, and the ids and classes they offer. */
export function pagesLoadingScript(jsPath: string): ScriptPages {
  return pagesUsing(jsPath, 'script');
}

/** Pages next to a script or stylesheet (its folder and the two above) that use it, and the ids and classes they offer. */
function pagesUsing(filePath: string, kind: 'script' | 'stylesheet'): ScriptPages {
  const dirs = nearDirs(filePath);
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
      const loads = fileRefs(text).some(r => r.kind === kind && samePath(resolveRef(r.value, dir) ?? '', filePath));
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

/** Problems of a stylesheet, with the ids and classes of the pages that link it. */
function checkCssFile(doc: vscode.TextDocument): PageProblem[] {
  const pages = doc.uri.scheme === 'file' ? pagesUsing(doc.uri.fsPath, 'stylesheet') : { pages: [] };
  const names = pages.ids ? { ids: pages.ids, classes: pages.classes } : undefined;
  return checkCss(doc.getText(), 0, { eol: eolOf(doc), indentUnit: indentUnit(doc), names, pageName: pages.pages.join(', ') || undefined });
}

const sqlCache = new Map<string, { stamp: string; text: string }>();

/** Tables, columns and column types of the .sql files next to a file (its folder and the two above). */
export function schemaNear(file: string | undefined, ownSql?: string): { schema: Schema; types: Map<string, string> } {
  const schema: Schema = new Map();
  const types = new Map<string, string>();
  if (ownSql) parseSchema(ownSql, schema, types);
  if (!file) return { schema, types };
  let read = 0;
  for (const dir of nearDirs(file)) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir).filter(n => SQL_FILE.test(n));
    } catch {
      continue;
    }
    for (const name of entries) {
      const abs = path.join(dir, name);
      if (ownSql !== undefined && samePath(abs, file)) continue;
      if (++read > MAX_SQL_FILES) return { schema, types };
      const open = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && samePath(d.uri.fsPath, abs));
      let text = open?.getText();
      if (text === undefined) {
        try {
          const st = fs.statSync(abs);
          if (st.size > MAX_SQL_BYTES) continue;
          const stamp = `${st.mtimeMs}:${st.size}`;
          const cached = sqlCache.get(abs);
          text = cached?.stamp === stamp ? cached.text : fs.readFileSync(abs, 'utf8');
          sqlCache.set(abs, { stamp, text });
        } catch {
          continue;
        }
      }
      parseSchema(text, schema, types);
    }
  }
  return { schema, types };
}

/** Problems of a .sql file, with the tables of the .sql files next to it. */
function checkSqlFile(doc: vscode.TextDocument): PageProblem[] {
  const text = doc.getText();
  const { schema, types } = schemaNear(doc.uri.scheme === 'file' ? doc.uri.fsPath : undefined, text);
  return checkSql(text, 0, { schema, types, eol: eolOf(doc) });
}

const eolOf = (doc: vscode.TextDocument): string => (doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');

const CHECK_DELAY_MS = 400;

/** Snippet text as plain text: placeholders keep their default text. */
const plainSnippet = (text: string): string =>
  text.replace(/\$\{\d+:([^}]*)\}|\$\d+/g, (_m, def?: string) => def ?? '').replace(/\\([$}\\])/g, '$1');

/** Page, HTML, CSS, form, PHP and SQL problems of an HTML or PHP page. */
function checkMarkup(text: string, ctx: PageContext): PageProblem[] {
  const problems = [...checkPage(text, ctx), ...checkHtml(text, ctx), ...checkFormsAndPhp(text, ctx)];
  if (ctx.languageId === 'php') {
    const dir = ctx.file ? path.dirname(ctx.file) : undefined;
    const included = dir ? includedPaths(text).map(p => readLocalFile(path.resolve(dir, p))).filter((t): t is string => t !== undefined) : [];
    problems.push(...checkPhp(text, { eol: ctx.eol, ...schemaNear(ctx.file), included }));
  }
  // Two rules may report the same spot (an unclosed tag that is also misspelled): keep the first.
  const seen = new Set<string>();
  return problems
    .sort((a, b) => a.start - b.start)
    .filter(p => {
      const key = `${p.start}:${p.end}:${p.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Problems of any checked document. */
function checkDocument(doc: vscode.TextDocument): PageProblem[] {
  if (isJs(doc.languageId)) return checkJsFile(doc);
  if (isCss(doc.languageId)) return checkCssFile(doc);
  if (isSql(doc.languageId)) return checkSqlFile(doc);
  return checkMarkup(doc.getText(), pageContext(doc));
}

function pageContext(doc: vscode.TextDocument): PageContext {
  return contextFor(doc.uri, doc.languageId, eolOf(doc), indentUnit(doc));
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

/** Checks every page, script, stylesheet and .sql file of the workspace (open ones as edited), whatever the page check setting says. */
export async function checkWorkspacePages(): Promise<PageReport[]> {
  const uris = (vscode.workspace.workspaceFolders?.length
    ? await vscode.workspace.findFiles('**/*.{html,htm,php,js,css,sql}', '**/{node_modules,vendor,.git}/**', 500)
    : vscode.workspace.textDocuments.filter(d => isCheckedLanguage(d.languageId) && d.uri.scheme === 'file').map(d => d.uri)
  ).filter(u => !/\.min\.(?:js|css)$/i.test(u.path));
  const reports: PageReport[] = [];
  for (const uri of uris) {
    const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    let text: string;
    try {
      text = open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      continue;
    }
    const ext = /\.(\w+)$/.exec(uri.path)?.[1].toLowerCase();
    const languageId = open?.languageId ?? ({ php: 'php', js: 'javascript', css: 'css', sql: 'sql' } as Record<string, string>)[ext ?? ''] ?? 'html';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    let problems: PageProblem[];
    if (isJs(languageId)) problems = checkScript(text, 0, { ...pagesLoadingScript(uri.fsPath), pageName: 'the page' });
    else if (isCss(languageId)) {
      const pages = pagesUsing(uri.fsPath, 'stylesheet');
      problems = checkCss(text, 0, { eol, indentUnit: '    ', names: pages.ids ? { ids: pages.ids, classes: pages.classes } : undefined });
    } else if (isSql(languageId)) problems = checkSql(text, 0, { ...schemaNear(uri.fsPath, text), eol });
    else problems = checkMarkup(text, contextFor(uri, languageId, eol, '    '));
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
      vscode.languages.registerCodeActionsProvider(
        ['html', 'php', 'javascript', 'css', 'sql', 'mysql'].map(language => ({ language })),
        this,
        { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, FIX_ALL_KIND] },
      ),
      vscode.commands.registerCommand(FIX_ALL_COMMAND, (uri: string) => this.fixAll(uri)),
      vscode.commands.registerCommand(NO_PROBLEMS_COMMAND, (count: number) =>
        count
          ? vscode.commands.executeCommand('workbench.actions.view.problems')
          : vscode.window.showInformationMessage('Workflow Optimizer checked this file: no problems found.'),
      ),
      vscode.commands.registerCommand(FIX_COMMAND, (uri: string, version: number, changes: TextChange[]) =>
        this.applyFix(uri, version, changes),
      ),
      vscode.commands.registerCommand(APPEND_COMMAND, (file: string, snippet: string) => appendSnippet(file, snippet)),
      vscode.workspace.onDidOpenTextDocument(doc => this.schedule(doc, 0)),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (!e.contentChanges.length) return;
        this.schedule(e.document, CHECK_DELAY_MS);
        // Pages and their scripts depend on each other (ids, functions): re-check the others too.
        // Stylesheets read the ids of their pages, PHP reads the tables of the .sql files.
        if (isCheckedLanguage(e.document.languageId)) this.refreshSoon(CHECK_DELAY_MS + 400);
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
    if (!this.active(doc)) return [];
    // Fix all on save (editor.codeActionsOnSave "source.fixAll") or from the Source Action menu.
    if (context.only && FIX_ALL_KIND.intersects(context.only) && !context.only.contains(vscode.CodeActionKind.QuickFix)) {
      const changes = this.fixAllChanges(doc);
      if (!changes.length) return [];
      const action = new vscode.CodeAction(`Workflow Optimizer: fix all ${changes.length === 1 ? 'problem' : 'problems'} in this file`, FIX_ALL_KIND);
      action.edit = new vscode.WorkspaceEdit();
      for (const c of changes) action.edit.replace(doc.uri, this.range(doc, c), c.text);
      return [action];
    }
    const problems = this.problems(doc);
    const actions: vscode.CodeAction[] = [];
    for (const diagnostic of context.diagnostics.filter(d => d.source === PAGE_CHECK_SOURCE)) {
      const problem = problems.find(p => p.code === diagnostic.code && this.range(doc, p).isEqual(diagnostic.range));
      for (const fix of problem?.fixes ?? []) actions.push(this.action(doc, diagnostic, fix));
    }
    // Ctrl+. anywhere in the file: fix everything at once, or hear that the file is fine.
    if (context.triggerKind === vscode.CodeActionTriggerKind.Invoke) actions.push(this.fileAction(doc, problems));
    return actions;
  }

  /** The item Ctrl+. always shows: "Fix all N problems", or what the check found when nothing can be fixed. */
  private fileAction(doc: vscode.TextDocument, problems: PageProblem[]): vscode.CodeAction {
    const fixable = problems.filter(p => this.autoFix(doc, p)).length;
    const n = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
    if (fixable) {
      const action = new vscode.CodeAction(`Workflow Optimizer: fix all ${fixable === problems.length ? '' : `${fixable} of `}${n(problems.length, 'problem')} in this file`, vscode.CodeActionKind.QuickFix);
      action.command = { command: FIX_ALL_COMMAND, title: action.title, arguments: [doc.uri.toString()] };
      return action;
    }
    const title = problems.length
      ? `Workflow Optimizer: ${n(problems.length, 'problem')} in this file, none can be fixed automatically`
      : 'Workflow Optimizer: no problems found in this file';
    const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
    action.command = { command: NO_PROBLEMS_COMMAND, title, arguments: [problems.length] };
    return action;
  }

  /** The fix "fix all" uses for a problem: its preferred one, when it only edits this file and needs no typing. */
  private autoFix(doc: vscode.TextDocument, p: PageProblem): TextChange[] | undefined {
    const fix = p.fixes.find(f => f.preferred) ?? (p.fixes.length === 1 ? p.fixes[0] : undefined);
    if (!fix || fix.createFile || fix.appendToFile || !fix.changes?.length) return undefined;
    // A snippet with an empty Tab stop (alt="$1", <title>$1</title>) waits for text only the user can write.
    if (fix.changes.some(c => c.snippet && /\$\d|\$\{\d+\}/.test(c.text))) return undefined;
    const changes = fix.changes.map(c => ({ start: c.start, end: c.end, text: c.snippet ? plainSnippet(c.text) : c.text }));
    // A fix that keeps the text as it is ("Rename this id" without a new name) changes nothing.
    if (changes.every(c => doc.getText(this.range(doc, c)) === c.text)) return undefined;
    return changes;
  }

  /** The edits of one "fix all" pass: the auto fix of each problem, skipping fixes that touch a spot already fixed. */
  private fixAllChanges(doc: vscode.TextDocument): TextChange[] {
    const taken: TextChange[] = [];
    const overlaps = (a: TextChange, b: TextChange): boolean => a.start < b.end && b.start < a.end || a.start === b.start || a.end === b.end && a.start === a.end;
    for (const p of this.problems(doc)) {
      const changes = this.autoFix(doc, p);
      if (!changes || changes.some(c => taken.some(t => overlaps(c, t)))) continue;
      taken.push(...changes);
    }
    return taken.sort((a, b) => a.start - b.start);
  }

  /** Applies every auto fix, then checks again (a fix may uncover the next problem), a few passes at most. */
  private async fixAll(uri: string): Promise<void> {
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri);
    if (!doc || !this.active(doc)) return;
    const before = this.problems(doc).length;
    let applied = 0;
    for (let pass = 0; pass < MAX_FIX_PASSES; pass++) {
      const changes = this.fixAllChanges(doc);
      if (!changes.length) break;
      const edit = new vscode.WorkspaceEdit();
      for (const c of changes) edit.replace(doc.uri, this.range(doc, c), c.text);
      const version = doc.version;
      if (!(await guardedEdit(() => vscode.workspace.applyEdit(edit))) || doc.version === version) break;
      applied++;
    }
    if (!applied) return;
    this.check(doc);
    const left = this.problems(doc);
    const fixed = Math.max(before - left.length, 0);
    const message = left.length
      ? `Workflow Optimizer fixed ${fixed} problem${fixed === 1 ? '' : 's'}. ${left.length} left: they need your choice (Ctrl+. on each, or see the Problems panel).`
      : `Workflow Optimizer fixed ${fixed} problem${fixed === 1 ? '' : 's'}: no problems left in this file.`;
    void vscode.window.showInformationMessage(message);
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
    return isCheckedLanguage(doc.languageId) && doc.uri.scheme !== 'git' && isEnabled(doc) && settings(doc).enablePageCheck;
  }

  private range(doc: vscode.TextDocument, p: { start: number; end: number }): vscode.Range {
    return new vscode.Range(doc.positionAt(p.start), doc.positionAt(p.end));
  }

  private problems(doc: vscode.TextDocument): PageProblem[] {
    const key = doc.uri.toString();
    const cached = this.results.get(key);
    if (cached && cached.version === doc.version) return cached.problems;
    const problems = checkDocument(doc);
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
    if (!isCheckedLanguage(doc.languageId)) {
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
