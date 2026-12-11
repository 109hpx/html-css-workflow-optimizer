import * as vscode from 'vscode';
import { errorMessage, guardedEdit, isEnabled, settings } from '../config';
import { complete } from './client';

const SYSTEM_PROMPT = [
  'You are a precise code refactoring engine.',
  'Rewrite the provided code according to the instruction.',
  'Return ONLY the raw code that replaces the selection: no explanations, no markdown, no code fences (```).',
  'Preserve the original language, indentation style and surrounding context compatibility.',
].join(' ');

export async function aiRefactorCommand(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const doc = editor.document;
  if (!isEnabled(doc)) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return;
  }
  const selection = editor.selection;
  if (selection.isEmpty) {
    void vscode.window.showWarningMessage('Select the code you want to refactor first.');
    return;
  }
  const original = doc.getText(selection);

  const input = await vscode.window.showInputBox({
    title: 'Workflow Optimizer: AI Refactor',
    prompt: 'Describe the change to apply to the selected code.',
    placeHolder: '@convert this layout to flexbox',
    value: '@',
    valueSelection: [1, 1],
    ignoreFocusOut: true,
    validateInput: v => (v.replace(/^\s*@/, '').trim() ? undefined : 'Type an instruction after "@".'),
  });
  if (input === undefined) return;
  const instruction = input.replace(/^\s*@/, '').trim();

  let result: string;
  try {
    result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Workflow Optimizer: waiting for ${settings().aiProvider}…`, cancellable: true },
      (_progress, token) => complete({
        system: SYSTEM_PROMPT,
        user: `Language: ${doc.languageId}\nInstruction: ${instruction}\n\nSelected code:\n${original}`,
      }, token),
    );
  } catch (err) {
    if (!(err instanceof vscode.CancellationError)) void vscode.window.showErrorMessage(`AI refactor failed: ${errorMessage(err)}`);
    return;
  }
  result = result.replace(/^(?:\r?\n)+|\s+$/g, '');
  if (!result) {
    void vscode.window.showWarningMessage('The AI provider returned an empty response.');
    return;
  }

  const choice = await vscode.window.showInformationMessage('Do you want to apply the changes?', 'Apply', 'Dismiss');
  if (choice !== 'Apply') return;
  if (doc.isClosed || doc.getText(selection) !== original) {
    void vscode.window.showWarningMessage('The selected code changed while waiting for the AI response. Changes were not applied.');
    return;
  }
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, selection, result);
  if (!(await guardedEdit(() => vscode.workspace.applyEdit(edit)))) {
    void vscode.window.showErrorMessage('Could not apply the AI changes to the document.');
  }
}
