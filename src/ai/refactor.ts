import * as vscode from 'vscode';
import { PROVIDER_LABELS, errorMessage, isEnabled, settings, updateSetting } from '../config';
import { AiError } from './client';
import { completeForEnhancer } from './routing';
import { InlinePreview, normalizeEol } from './inlinePreview';

const SYSTEM_PROMPT = [
  'You are a precise code refactoring engine.',
  'Rewrite the provided code according to the instruction.',
  'Return ONLY the raw code that replaces the selection: no explanations, no markdown, no code fences (```).',
  'Preserve the original language, indentation style and surrounding context compatibility.',
].join(' ');

const FIX_ACTIONS = {
  setApiKey: { label: 'Set API Key', command: 'workflowOptimizer.setApiKey' },
  selectModel: { label: 'Select Model', command: 'workflowOptimizer.selectModel' },
} as const;

let activePreview: InlinePreview | undefined;

/**
 * Asks the provider for a rewrite; `rejected` is the previous attempt when the user pressed Redo.
 * A failed or empty response offers Retry (and a fix such as Set API Key when one applies).
 */
async function requestRefactor(doc: vscode.TextDocument, instruction: string, original: string, rejected?: string): Promise<string | undefined> {
  const retry = rejected === undefined
    ? ''
    : `\n\nThe user rejected this previous attempt:\n${rejected}\n\nDo the same instruction again and produce a different, improved version.`;
  for (;;) {
    let failure: string;
    let fix: (typeof FIX_ACTIONS)[keyof typeof FIX_ACTIONS] | undefined;
    try {
      const answer = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: rejected === undefined ? 'Workflow Enhancer is working…' : 'Workflow Enhancer is trying again…',
          cancellable: true,
        },
        (_progress, token) => completeForEnhancer({
          system: SYSTEM_PROMPT,
          user: `Language: ${doc.languageId}\nInstruction: ${instruction}\n\nSelected code:\n${original}${retry}`,
          temperature: rejected === undefined ? 0.2 : 0.7,
        }, token, settings(doc)),
      );
      if (answer.limited.length) {
        const names = answer.limited.map(p => PROVIDER_LABELS[p]).join(', ');
        vscode.window.setStatusBarMessage(`Workflow Enhancer: ${names} reached the usage limit, ${PROVIDER_LABELS[answer.provider]} answered.`, 8000);
      }
      const trimmed = answer.text.replace(/^(?:\r?\n)+|\s+$/g, '');
      // Keep the selection's trailing line break so the next line is not joined onto the result.
      if (trimmed) return trimmed + (/\r?\n[ \t]*$/.exec(original)?.[0] ?? '');
      failure = 'Workflow Enhancer received an empty response.';
    } catch (err) {
      if (err instanceof vscode.CancellationError) return undefined;
      failure = `Workflow Enhancer failed: ${errorMessage(err)}`;
      if (err instanceof AiError && err.fix) fix = FIX_ACTIONS[err.fix];
    }

    const choice = await vscode.window.showErrorMessage(failure, 'Retry', ...(fix ? [fix.label] : []));
    if (choice === 'Retry') continue;
    if (fix && choice === fix.label) void vscode.commands.executeCommand(fix.command);
    return undefined;
  }
}

/** `preset` (e.g. from a keybinding's "args") skips the instruction prompt. */
export async function enhanceSelectionCommand(preset?: unknown): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const doc = editor.document;
  if (!isEnabled(doc)) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return;
  }
  if (!settings(doc).enableEnhancer) {
    if ((await vscode.window.showWarningMessage('Workflow Enhancer is disabled.', 'Enable')) === 'Enable') {
      await updateSetting('enableEnhancer', true);
    }
    return;
  }
  // Only one preview at a time: discard an unfinished one before reading the selection.
  if (activePreview?.isActive) await activePreview.revert();
  activePreview = undefined;

  const selection = editor.selection;
  if (selection.isEmpty) {
    void vscode.window.showWarningMessage('Select the code you want to enhance first.');
    return;
  }
  const original = doc.getText(selection);

  const input = typeof preset === 'string' && preset.replace(/^\s*@/, '').trim() ? preset : await vscode.window.showInputBox({
    title: 'Workflow Enhancer',
    prompt: 'Describe the change to apply to the selected code.',
    placeHolder: '@convert this layout to flexbox',
    value: '@',
    valueSelection: [1, 1],
    ignoreFocusOut: true,
    validateInput: v => (v.replace(/^\s*@/, '').trim() ? undefined : 'Type an instruction after "@".'),
  });
  if (input === undefined) return;
  const instruction = input.replace(/^\s*@/, '').trim();

  let result = await requestRefactor(doc, instruction, original);
  if (result === undefined) return;
  if (normalizeEol(result) === normalizeEol(original)) {
    void vscode.window.showInformationMessage('Workflow Enhancer proposed no changes.');
    return;
  }

  if ((await vscode.window.showInformationMessage('Do you want to apply the changes?', 'Preview', 'Dismiss')) !== 'Preview') return;
  if (doc.isClosed || doc.getText(selection) !== original) {
    void vscode.window.showWarningMessage('The selected code changed while Workflow Enhancer was working. Nothing was changed.');
    return;
  }

  let range: vscode.Range = selection;
  for (let attempt = 1; ; attempt++) {
    const preview = await InlinePreview.show(doc, range, original, result);
    if (!preview) {
      void vscode.window.showErrorMessage('Could not show the preview in the document.');
      return;
    }
    activePreview = preview;
    preview.reveal();

    const choice = await vscode.window.showInformationMessage(
      attempt === 1 ? 'Previewing the changes in the editor. Apply them?' : `Previewing attempt ${attempt}. Apply it?`,
      'Apply',
      'Redo',
    );
    if (!preview.isActive) return; // Replaced by a newer request or the document was closed.
    if (choice === 'Apply') {
      preview.accept();
      activePreview = undefined;
      return;
    }

    // Redo or a closed notification: put the original code back first.
    const restored = await preview.revert();
    activePreview = undefined;
    if (!restored) {
      void vscode.window.showInformationMessage('You edited the previewed code, so it was kept as is.');
      return;
    }
    if (choice !== 'Redo') return;

    const next = await requestRefactor(doc, instruction, original, result);
    if (next === undefined) return;
    if (doc.isClosed || normalizeEol(doc.getText(restored)) !== normalizeEol(original)) {
      void vscode.window.showWarningMessage('The code changed while Workflow Enhancer was working. Redo was cancelled.');
      return;
    }
    result = next;
    range = restored;
  }
}
