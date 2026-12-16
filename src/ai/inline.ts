import * as vscode from 'vscode';
import { PROVIDER_LABELS, errorMessage, settings } from '../config';
import { complete, providerReady } from './client';
import { providerConfig } from './credentials';
import { inlineProvider } from './routing';
import { isExamActive } from '../exam/examMode';
import { recordError } from '../errorReport';

const PREFIX_CHARS = 3000;
const SUFFIX_CHARS = 800;
const SYSTEM_PROMPT = [
  'You are an inline code completion engine for HTML, CSS and JavaScript.',
  'Given the code before and after the cursor, return ONLY the text to insert at the cursor.',
  'Keep it short (at most a few lines). Do not repeat existing code. No explanations, no markdown, no code fences.',
  'Return an empty response if no useful completion exists.',
].join(' ');

function wait(ms: number, token: vscode.CancellationToken): Promise<boolean> {
  return new Promise(resolve => {
    if (token.isCancellationRequested) return resolve(false);
    const timer = setTimeout(() => {
      sub.dispose();
      resolve(true);
    }, ms);
    const sub = token.onCancellationRequested(() => {
      clearTimeout(timer);
      sub.dispose();
      resolve(false);
    });
  });
}

export class InlineHelper implements vscode.InlineCompletionItemProvider {
  async provideInlineCompletionItems(
    doc: vscode.TextDocument,
    pos: vscode.Position,
    ctx: vscode.InlineCompletionContext,
    token: vscode.CancellationToken,
  ): Promise<vscode.InlineCompletionItem[] | undefined> {
    const s = settings(doc);
    if (!s.enable || !s.enableInlineHelper || isExamActive()) return undefined;
    const manual = ctx.triggerKind === vscode.InlineCompletionTriggerKind.Invoke;
    if (!manual && s.inlineTriggerMode === 'MANUAL') return undefined;
    // Independent of Enable Enhancer; the mode only decides which provider answers.
    const provider = inlineProvider(s);
    if (!providerReady(await providerConfig(provider))) {
      if (manual) vscode.window.setStatusBarMessage(`Workflow Optimizer: run "Set API Key" for ${PROVIDER_LABELS[provider]} to use the inline helper.`, 4000);
      return undefined;
    }

    const line = doc.lineAt(pos.line).text;
    // Automatic mode only completes at the end of a line to stay unobtrusive.
    if (!manual && line.slice(pos.character).trim() !== '') return undefined;
    if (!manual && !(await wait(s.inlineDelayMs, token))) return undefined;

    // With the suggestion list open, VS Code only shows inline text that continues the selected item,
    // so complete as if that item were already inserted and return it together with the continuation.
    const selected = ctx.selectedCompletionInfo;
    const replaceFrom = selected?.range.start ?? pos;
    const chosen = selected?.text ?? '';
    const offset = doc.offsetAt(pos);
    const prefix = doc.getText(new vscode.Range(doc.positionAt(Math.max(0, doc.offsetAt(replaceFrom) - PREFIX_CHARS)), replaceFrom)) + chosen;
    const suffix = doc.getText(new vscode.Range(pos, doc.positionAt(offset + SUFFIX_CHARS)));
    if (!prefix.trim()) return undefined;

    try {
      let text = await complete({
        system: SYSTEM_PROMPT,
        user: `Language: ${doc.languageId}\n<before_cursor>\n${prefix}\n</before_cursor>\n<after_cursor>\n${suffix}\n</after_cursor>`,
        maxTokens: 160,
        temperature: 0.1,
      }, token, provider);
      if (token.isCancellationRequested) return undefined;
      const linePrefix = (line.slice(0, replaceFrom.character) + chosen).trimStart();
      if (linePrefix && text.startsWith(linePrefix)) text = text.slice(linePrefix.length);
      text = text.replace(/\s+$/, '');
      if (!text.trim()) return undefined;
      return [new vscode.InlineCompletionItem(chosen + text, selected?.range ?? new vscode.Range(pos, pos))];
    } catch (err) {
      if (!(err instanceof vscode.CancellationError)) recordError('Inline helper', err, doc);
      if (manual && !(err instanceof vscode.CancellationError)) {
        vscode.window.setStatusBarMessage(`Workflow Optimizer: ${errorMessage(err)}`, 5000);
      }
      return undefined;
    }
  }
}
