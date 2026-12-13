import * as vscode from 'vscode';
import { isEnabled, settings } from '../config';
import { insidePhp } from '../sync/htmlParse';
import { PHP_TEMPLATES, SQL_TEMPLATES, Schema, Template, parseSchema, sqlWants } from './sqlText';

const SOURCE = 'Workflow Optimizer';
const MAX_SQL_FILES = 20;
const SQL_START = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|SHOW|GRANT|REPLACE|DESCRIBE)\b/i;
/** A PHP string that is going to hold SQL: $sql = "…", $zapytanie = "…", mysqli_query($conn, "…"), ->query("…"). */
const SQL_STRING_PLACE = /(?:\$\w*(?:sql|zapyt|query|kwerend)\w*\s*=|mysqli_query\s*\(\s*\$\w+\s*,|->\s*query\s*\()\s*$/i;
/** After these words a space opens the list (tables or columns come next). */
const NAME_FOLLOWS = /\b(?:SELECT|FROM|JOIN|INTO|UPDATE|TABLE|WHERE|BY|SET|AND|OR|ON|DESCRIBE)\s$/i;

/** The PHP string the cursor is in on its line: its quote and the text before the cursor; undefined outside strings. */
function phpStringAt(before: string): { quote: string; start: number } | undefined {
  let quote = '';
  let start = 0;
  for (let i = 0; i < before.length; i++) {
    const c = before[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
      start = i + 1;
    } else if (c === '#' || (c === '/' && before[i + 1] === '/')) {
      return undefined;
    }
  }
  return quote ? { quote, start } : undefined;
}

function templateItems(templates: readonly Template[], range: vscode.Range | undefined, inString: boolean): vscode.CompletionItem[] {
  return templates.map(t => {
    const item = new vscode.CompletionItem({ label: t.label, description: SOURCE }, vscode.CompletionItemKind.Snippet);
    item.insertText = new vscode.SnippetString(inString ? t.body.replace(/;$/, '') : t.body);
    item.detail = t.detail;
    item.documentation = new vscode.MarkdownString().appendCodeblock(t.body.replace(/\$\{\d+(?::([^}]*)|\|([^|]*)[^}]*\|)\}|\$\d+/g, (_m, a?: string, b?: string) => a ?? b?.split(',')[0] ?? '').replace(/\\\$/g, '$'), inString || templates === SQL_TEMPLATES ? 'sql' : 'php');
    item.sortText = `~${t.label}`;
    if (range) item.range = range;
    return item;
  });
}

/**
 * SQL help: statement templates and the tables and columns of the workspace's .sql files, in .sql files and in SQL
 * strings of PHP code; mysqli templates in PHP code.
 */
export class SqlCompletionProvider implements vscode.CompletionItemProvider, vscode.Disposable {
  private schema: Promise<Schema> | undefined;
  private readonly disposables: vscode.Disposable[];

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.sql');
    const reset = (): void => {
      this.schema = undefined;
    };
    this.disposables = [
      watcher,
      watcher.onDidCreate(reset),
      watcher.onDidChange(reset),
      watcher.onDidDelete(reset),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.document.languageId === 'sql') reset();
      }),
    ];
  }

  dispose(): void {
    vscode.Disposable.from(...this.disposables).dispose();
  }

  /** Tables and columns of the .sql files of the workspace (open ones as edited). */
  private loadSchema(): Promise<Schema> {
    this.schema ??= (async () => {
      const schema: Schema = new Map();
      const uris = vscode.workspace.workspaceFolders?.length
        ? await vscode.workspace.findFiles('**/*.sql', '**/{node_modules,vendor,.git}/**', MAX_SQL_FILES)
        : vscode.workspace.textDocuments.filter(d => d.languageId === 'sql').map(d => d.uri);
      for (const uri of uris) {
        const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
        try {
          parseSchema(open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)), schema);
        } catch {
          // unreadable: skipped
        }
      }
      return schema;
    })();
    return this.schema;
  }

  async provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position, _t: vscode.CancellationToken, context: vscode.CompletionContext): Promise<vscode.CompletionItem[] | undefined> {
    if (!isEnabled(doc) || !settings(doc).enablePhpSqlTemplates) return undefined;
    const line = doc.lineAt(pos.line).text;
    const before = line.slice(0, pos.character);
    if (context.triggerCharacter === ' ' && !NAME_FOLLOWS.test(before)) return undefined;

    if (doc.languageId === 'sql') {
      const text = doc.getText();
      const offset = doc.offsetAt(pos);
      const start = text.lastIndexOf(';', offset - 1) + 1;
      const endSemi = text.indexOf(';', offset);
      const statementBefore = text.slice(start, offset).replace(/--[^\n]*/g, '');
      return this.sqlItems(statementBefore, text.slice(start, endSemi < 0 ? text.length : endSemi), false);
    }

    if (doc.languageId !== 'php' || !insidePhp(doc.getText(new vscode.Range(new vscode.Position(0, 0), pos)))) return undefined;
    const str = phpStringAt(before);
    if (str) {
      const content = before.slice(str.start);
      const sqlPlace = SQL_STRING_PLACE.test(before.slice(0, str.start - 1));
      if (content.trim() ? !SQL_START.test(content) : !sqlPlace) return undefined;
      const close = line.indexOf(str.quote, pos.character);
      const statement = content + line.slice(pos.character, close < 0 ? line.length : close);
      return this.sqlItems(content, statement, true);
    }
    if (context.triggerKind === vscode.CompletionTriggerKind.TriggerCharacter || /(?:->|::|\$)\w*$/.test(before)) return undefined;
    return templateItems(PHP_TEMPLATES, undefined, false);
  }

  private async sqlItems(before: string, statement: string, inString: boolean): Promise<vscode.CompletionItem[]> {
    const schema = await this.loadSchema();
    const want = sqlWants(before, statement, schema);
    if (want.kind === 'statement') return templateItems(SQL_TEMPLATES, undefined, inString);
    const items: vscode.CompletionItem[] = [];
    if (want.kind === 'tables' || want.kind === 'both') {
      for (const [table, columns] of schema) {
        const item = new vscode.CompletionItem({ label: table, description: `table, ${columns.length} column${columns.length === 1 ? '' : 's'}` }, vscode.CompletionItemKind.Struct);
        item.sortText = `1${table}`;
        items.push(item);
      }
    }
    if (want.kind !== 'tables') {
      for (const table of want.tables) {
        for (const column of schema.get(table) ?? []) {
          const item = new vscode.CompletionItem({ label: column, description: table }, vscode.CompletionItemKind.Field);
          item.sortText = `0${column}`;
          items.push(item);
        }
      }
    }
    return items;
  }
}
