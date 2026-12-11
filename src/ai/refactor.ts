import * as vscode from 'vscode';
import { errorMessage, guardedEdit, isEnabled, settings } from '../config';
import { complete } from './client';
import { PROVIDER_LABELS } from './credentials';

const SYSTEM_PROMPT = [
  'You are a precise code refactoring engine.',
  'Rewrite the provided code according to the instruction.',
  'Return ONLY the raw code that replaces the selection: no explanations, no markdown, no code fences (```).',
  'Preserve the original language, indentation style and surrounding context compatibility.',
].join(' ');

export const PREVIEW_SCHEME = 'workflow-optimizer-preview';
const previewContents = new Map<string, string>();
let previewCounter = 0;

/** Serves the read-only "Original" / "Proposed" documents shown in the preview diff. */
export const previewContentProvider: vscode.TextDocumentContentProvider = {
  provideTextDocumentContent: uri => previewContents.get(uri.toString()) ?? '',
};

/** Opens a side-by-side diff of the whole file: current text vs. text with the AI change applied. */
async function openPreview(doc: vscode.TextDocument, original: string, proposed: string): Promise<vscode.Uri[]> {
  const id = ++previewCounter;
  const name = doc.uri.path.split('/').pop() || 'Untitled';
  const left = vscode.Uri.from({ scheme: PREVIEW_SCHEME, path: `/${id}/original/${name}` });
  const right = vscode.Uri.from({ scheme: PREVIEW_SCHEME, path: `/${id}/proposed/${name}` });
  previewContents.set(left.toString(), original);
  previewContents.set(right.toString(), proposed);
  // Match the source language even for untitled files whose name carries no extension.
  for (const uri of [left, right]) {
    const preview = await vscode.workspace.openTextDocument(uri);
    if (preview.languageId !== doc.languageId) await vscode.languages.setTextDocumentLanguage(preview, doc.languageId);
  }
  await vscode.commands.executeCommand('vscode.diff', left, right, `AI Refactor: ${name} (Original ↔ Proposed)`, { preview: false });
  return [left, right];
}

async function closePreview(uris: vscode.Uri[]): Promise<void> {
  const keys = new Set(uris.map(u => u.toString()));
  const tabs = vscode.window.tabGroups.all
    .flatMap(group => group.tabs)
    .filter(tab => tab.input instanceof vscode.TabInputTextDiff && keys.has(tab.input.modified.toString()));
  if (tabs.length) await vscode.window.tabGroups.close(tabs);
  keys.forEach(key => previewContents.delete(key));
}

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
      { location: vscode.ProgressLocation.Notification, title: `Workflow Optimizer: waiting for ${PROVIDER_LABELS[settings().aiProvider]}…`, cancellable: true },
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
  if (result === original) {
    void vscode.window.showInformationMessage('The AI provider proposed no changes.');
    return;
  }

  let previewUris: vscode.Uri[] | undefined;
  try {
    let choice = await vscode.window.showInformationMessage('Do you want to apply the changes?', 'Apply', 'Preview', 'Dismiss');
    if (choice === 'Preview') {
      const text = doc.getText();
      const proposed = text.slice(0, doc.offsetAt(selection.start)) + result + text.slice(doc.offsetAt(selection.end));
      previewUris = await openPreview(doc, text, proposed);
      choice = await vscode.window.showInformationMessage('Do you want to apply the changes?', 'Apply', 'Dismiss');
    }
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
  } finally {
    if (previewUris) {
      await closePreview(previewUris);
      if (!doc.isClosed) await vscode.window.showTextDocument(doc, { viewColumn: editor.viewColumn });
    }
  }
}
