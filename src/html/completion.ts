import * as vscode from 'vscode';
import { isEnabled } from '../config';
import { CSS_TEMPLATE, HTML_TEMPLATE, TAG_SNIPPETS } from './templates';

/** Offers a boilerplate when the trigger char is the only content of the line ("@" / "#" + Enter). */
function templateItem(doc: vscode.TextDocument, pos: vscode.Position, trigger: string, label: string, body: string): vscode.CompletionItem[] | undefined {
  const line = doc.lineAt(pos.line).text;
  if (line.slice(0, pos.character).trim() !== trigger || line.slice(pos.character).trim() !== '') return undefined;
  const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Snippet);
  item.range = new vscode.Range(pos.line, line.indexOf(trigger), pos.line, pos.character);
  item.insertText = body;
  item.filterText = trigger;
  item.sortText = '!';
  item.preselect = true;
  item.detail = 'Workflow Optimizer template';
  return [item];
}

function insideEmbeddedBlock(before: string): boolean {
  const lower = before.toLowerCase();
  return ['script', 'style'].some(t => lower.lastIndexOf(`<${t}`) > lower.lastIndexOf(`</${t}`));
}

export class HtmlCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): vscode.CompletionItem[] | undefined {
    if (!isEnabled(doc)) return undefined;
    const template = templateItem(doc, pos, '@', 'HTML5 page template', HTML_TEMPLATE);
    if (template) return template;

    const before = doc.getText(new vscode.Range(new vscode.Position(0, 0), pos));
    if (insideEmbeddedBlock(before)) return undefined;

    // Current word, optionally including a leading "<".
    const word = /<?[a-zA-Z]*$/.exec(before)![0];
    const wordStart = before.length - word.length;
    const lastLt = before.lastIndexOf('<');
    const insideTag = lastLt > before.lastIndexOf('>') && !(word.startsWith('<') && lastLt === wordStart);
    if (insideTag) return undefined;

    const range = new vscode.Range(doc.positionAt(wordStart), pos);
    return Object.entries(TAG_SNIPPETS).map(([tag, body]) => {
      const item = new vscode.CompletionItem(tag, vscode.CompletionItemKind.Snippet);
      item.insertText = new vscode.SnippetString(body);
      item.range = range;
      item.filterText = word.startsWith('<') ? `<${tag}` : tag;
      item.sortText = `0_${tag}`;
      item.detail = 'Workflow Optimizer snippet';
      item.documentation = new vscode.MarkdownString().appendCodeblock(body.replace(/\$\d/g, ''), 'html');
      return item;
    });
  }
}

export class CssCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): vscode.CompletionItem[] | undefined {
    return isEnabled(doc) ? templateItem(doc, pos, '#', 'CSS base template', CSS_TEMPLATE) : undefined;
  }
}
