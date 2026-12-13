import * as path from 'path';
import * as vscode from 'vscode';
import { isEnabled, settings } from '../config';
import { definedFunctions } from '../check/jsRules';
import { pagesLoadingScript, readLocalFile } from '../check/pageCheck';
import { PageNames, fileRefs, inlineScripts, pageNames, resolveRef } from '../check/pageRules';
import { insidePhp } from '../sync/htmlParse';
import { isJavaScriptAt } from './statementTemplates';

const SOURCE = 'Workflow Optimizer';

/** Snippets for the DOM tasks of exam pages; ${…} are Tab stops, $0 is where the cursor ends. */
export const JS_SNIPPETS: readonly { label: string; detail: string; body: string; pickId?: boolean }[] = [
  { label: 'getById', detail: "document.getElementById('…')", body: "document.getElementById('$1')$0", pickId: true },
  { label: 'numberFromInput', detail: 'the number typed in an <input>', body: "Number(document.getElementById('$1').value)$0", pickId: true },
  { label: 'textFromInput', detail: 'the text typed in an <input>', body: "document.getElementById('$1').value$0", pickId: true },
  { label: 'showResult', detail: 'put a result into an element', body: "document.getElementById('$1').innerHTML = $0;", pickId: true },
  { label: 'onClick', detail: 'run code when a button is clicked', body: "document.getElementById('$1').addEventListener('click', function () {\n\t$0\n});", pickId: true },
  { label: 'checkedValue', detail: 'value of the checked radio button of a group', body: "document.querySelector('input[name=\"$1\"]:checked').value$0" },
  { label: 'isChecked', detail: 'is a checkbox ticked', body: "document.getElementById('$1').checked$0", pickId: true },
  { label: 'setStyle', detail: 'change the CSS of an element', body: "document.getElementById('$1').style.${2:color} = '$3';$0", pickId: true },
  { label: 'toggleClass', detail: 'switch a class on and off', body: "document.getElementById('$1').classList.toggle('$2');$0", pickId: true },
  { label: 'addElement', detail: 'createElement + appendChild', body: "const ${1:item} = document.createElement('${2:li}');\n${1:item}.textContent = ${3:'text'};\ndocument.getElementById('$4').appendChild(${1:item});$0" },
  { label: 'randomInt', detail: 'whole number from min to max', body: 'Math.floor(Math.random() * (${2:10} - ${1:1} + 1)) + ${1:1}$0' },
  { label: 'promptNumber', detail: 'ask for a number', body: "parseInt(prompt('$1'))$0" },
  { label: 'roundTo2', detail: 'number with 2 decimal places', body: '${1:value}.toFixed(2)$0' },
  { label: 'forArray', detail: 'go through an array by index', body: 'for (let i = 0; i < ${1:array}.length; i++) {\n\t$0\n}' },
  { label: 'forOf', detail: 'go through the items of an array', body: 'for (const ${2:item} of ${1:array}) {\n\t$0\n}' },
  { label: 'arraySum', detail: 'sum of the numbers in an array', body: 'let ${2:sum} = 0;\nfor (let i = 0; i < ${1:array}.length; i++) {\n\t${2:sum} += ${1:array}[i];\n}\n$0' },
  { label: 'everySecond', detail: 'setInterval', body: 'setInterval(function () {\n\t$0\n}, ${1:1000});' },
  { label: 'afterDelay', detail: 'setTimeout', body: 'setTimeout(function () {\n\t$0\n}, ${1:1000});' },
  { label: 'onPageLoad', detail: 'run code when the page is ready', body: "document.addEventListener('DOMContentLoaded', function () {\n\t$0\n});" },
  { label: 'switchCase', detail: 'switch with case and default', body: 'switch ($1) {\n\tcase ${2:1}:\n\t\t$0\n\t\tbreak;\n\tdefault:\n\t\tbreak;\n}' },
];

const DOM_CALL = /(getElementById|getElementsByClassName|querySelector(?:All)?)\(\s*(["'`])([#.]?)([\w-]*)$/;
const HANDLER_ATTR = /(?<![\w:-])on[a-z]+\s*=\s*(["'])\s*([\w$]*)$/i;

/** Ids and classes the code at this place can reach: the page itself, or the pages that load the script file. */
function namesFor(doc: vscode.TextDocument): PageNames {
  if (doc.languageId === 'javascript') return doc.uri.scheme === 'file' ? pagesLoadingScript(doc.uri.fsPath) : {};
  return pageNames(doc.getText(), doc.languageId);
}

/** Functions a page's handlers can call: its inline scripts and the local script files it loads. */
function pageFunctions(doc: vscode.TextDocument): Set<string> {
  const text = doc.getText();
  const out = new Set<string>();
  inlineScripts(text).forEach(s => definedFunctions(s.code).forEach(f => out.add(f)));
  if (doc.uri.scheme === 'file') {
    const dir = path.dirname(doc.uri.fsPath);
    for (const ref of fileRefs(text)) {
      const abs = ref.kind === 'script' ? resolveRef(ref.value, dir) : undefined;
      const code = abs && readLocalFile(abs);
      if (code) definedFunctions(code).forEach(f => out.add(f));
    }
  }
  return out;
}

/** True when the cursor is inside a string (or a line comment) of the line, by counting quotes before it. */
function inStringOrComment(before: string): boolean {
  let quote = '';
  for (let i = 0; i < before.length; i++) {
    const c = before[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
    } else if (c === '/' && before[i + 1] === '/') {
      return true;
    }
  }
  return quote !== '';
}

/**
 * JavaScript suggestions: the page's ids and classes inside getElementById('…') and querySelector('…'), its functions
 * in onclick="…", and snippets for the usual exam tasks.
 */
export class JsCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position, _t: vscode.CancellationToken, context: vscode.CompletionContext): vscode.CompletionItem[] | undefined {
    if (!isEnabled(doc) || !settings(doc).enableJsTemplates) return undefined;
    const before = doc.lineAt(pos.line).text.slice(0, pos.character);
    const inJs = isJavaScriptAt(doc, pos);

    if (!inJs) {
      // onclick="…" in the markup of a page.
      const m = doc.languageId === 'javascript' ? null : HANDLER_ATTR.exec(before);
      if (!m || (doc.languageId === 'php' && insidePhp(doc.getText(new vscode.Range(new vscode.Position(0, 0), pos))))) return undefined;
      const range = new vscode.Range(pos.translate(0, -m[2].length), pos);
      return [...pageFunctions(doc)].map(name => {
        const item = new vscode.CompletionItem({ label: `${name}()`, description: 'function of this page' }, vscode.CompletionItemKind.Function);
        item.insertText = `${name}()`;
        item.filterText = name;
        item.range = range;
        item.sortText = `0${name}`;
        return item;
      });
    }

    const call = DOM_CALL.exec(before);
    if (call) {
      const [, fn, , prefix, word] = call;
      const names = namesFor(doc);
      const wantIds = fn === 'getElementById' || (fn.startsWith('querySelector') && prefix !== '.');
      const wantClasses = fn === 'getElementsByClassName' || (fn.startsWith('querySelector') && prefix !== '#');
      const lead = fn.startsWith('querySelector') && !prefix;
      const range = new vscode.Range(pos.translate(0, -word.length), pos);
      const items: vscode.CompletionItem[] = [];
      if (wantIds) {
        for (const [id, tag] of names.ids ?? []) {
          const label = lead ? `#${id}` : id;
          const item = new vscode.CompletionItem({ label, description: `<${tag}>` }, vscode.CompletionItemKind.Reference);
          item.insertText = label;
          item.filterText = id;
          item.range = range;
          item.sortText = `0${id}`;
          items.push(item);
        }
      }
      if (wantClasses) {
        for (const cls of names.classes ?? []) {
          const label = lead ? `.${cls}` : cls;
          const item = new vscode.CompletionItem({ label, description: 'class' }, vscode.CompletionItemKind.Value);
          item.insertText = label;
          item.filterText = cls;
          item.range = range;
          item.sortText = `1${cls}`;
          items.push(item);
        }
      }
      return items;
    }

    // Exam snippets: only where a statement or an expression can start, never after "." or inside strings.
    if (context.triggerKind === vscode.CompletionTriggerKind.TriggerCharacter) return undefined;
    if (inStringOrComment(before) || /\.\s*[\w$]*$/.test(before)) return undefined;
    return JS_SNIPPETS.map(s => {
      const item = new vscode.CompletionItem({ label: s.label, description: SOURCE }, vscode.CompletionItemKind.Snippet);
      item.insertText = new vscode.SnippetString(s.body);
      item.detail = s.detail;
      item.documentation = new vscode.MarkdownString().appendCodeblock(s.body.replace(/\$\{\d+:([^}]*)\}|\$\d+/g, '$1'), 'javascript');
      item.sortText = `~${s.label}`;
      // The id goes first: the list of the page's ids opens inside the quotes.
      if (s.pickId) item.command = { command: 'editor.action.triggerSuggest', title: 'Suggest ids' };
      return item;
    });
  }
}
