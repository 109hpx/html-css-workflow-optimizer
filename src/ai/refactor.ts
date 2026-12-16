import * as path from 'path';
import * as vscode from 'vscode';
import { PROVIDER_LABELS, errorMessage, isEnabled, settings, updateSetting } from '../config';
import { EnhancerAnswer, parseAnswer } from './answerFormat';
import { attachmentName, attachments, manageAttachments } from './attachments';
import { AiError } from './client';
import { FileChange, applyChanges, applyWithUndo, closeChanges, describeChanges, planChanges, showChanges, undoApplied } from './fileChanges';
import { allowedFolder, ensureFolderAccess, folderAccessCommand, folderName, isInside, relativePath } from './folderAccess';
import { InlinePreview, normalizeEol } from './inlinePreview';
import { LiveAnswer } from './liveAnswer';
import { buildContext } from './projectContext';
import { completeForEnhancer } from './routing';
import { EXAM_AI_OFF, isExamActive } from '../exam/examMode';
import { SEND_REPORT, recordError, reportButton, sendReport } from '../errorReport';

const PHP_RULES = [
  'In PHP files keep every <?php … ?> block complete and valid, and keep HTML outside PHP blocks unless it is printed with echo.',
  'For MySQL use the mysqli extension unless the existing code uses PDO, take table and column names from the provided SQL or code, check query results, escape printed values with htmlspecialchars and close the connection.',
].join(' ');

const SINGLE_FILE_PROMPT = [
  'You are a precise code refactoring engine.',
  'Rewrite the provided code according to the instruction.',
  'Return ONLY the raw code that replaces the selection (or that is inserted at the cursor when nothing is selected):',
  'no explanations, no markdown, no code fences (```).',
  'Preserve the original language, indentation style and surrounding context compatibility.',
  'No other files can be created: when the instruction needs CSS or JavaScript in an HTML file, put it in <style> and <script> elements inside the returned code.',
  PHP_RULES,
  'Attachments, if any, are reference material for the task.',
].join(' ');

const FOLDER_PROMPT = [
  'You are a precise web development assistant working on a project folder in VS Code.',
  'Carry out the instruction. You may change the selected code, create new files and overwrite existing files of the project folder.',
  'Answer ONLY with blocks in this exact format, with nothing before or between them:',
  '@@@ SELECTION',
  '<the code that replaces the selected code; when nothing is selected, the code to insert at the cursor>',
  '@@@ FILE <path relative to the project folder, for example css/style.css, on the same line>',
  '<the complete content of that file>',
  'Example of a FILE block (the path is on the marker line itself):',
  '@@@ FILE css/style.css',
  '.box { color: red; }',
  'Rules:',
  '- The instruction is about the selected code (marked ⟦SELECTION⟧ … ⟦/SELECTION⟧ in the current file): "this element", "this div" and the like mean the selected one. Change or style that code, using its existing class or adding one; do not wrap it or add new elements unless the instruction asks for them.',
  '- Leave out the SELECTION block when the selected code stays as it is; add one FILE block per file to create or overwrite.',
  '- FILE paths are relative to the project folder, like the "Current file" path (for a page in sklep1/, its stylesheet is sklep1/styl.css); href and src are relative to the HTML file.',
  '- Put CSS in .css files and JavaScript in .js files unless the instruction asks for inline code, and link new files from the HTML page: <link rel="stylesheet" href="…"> in <head> and <script src="…" defer></script>. href and src are relative to the HTML file.',
  '- Never put new CSS in a <style> element or a style attribute, and never put new JavaScript in a <script> element without src (calling a function from onclick and similar attributes is fine). When the page already links a stylesheet or a script, add the new code to that file; otherwise create one next to the page (for example styl.css or skrypt.js) and link it.',
  '- To change the current file outside the selection (for example to add a <link> to <head>), return the whole current file in a FILE block instead of a SELECTION block.',
  '- A FILE block replaces the whole file: write its complete content and keep the existing code that should stay.',
  '- Only create or change the files the instruction needs. Preserve indentation style.',
  '- No explanations, no markdown, no code fences.',
  `- ${PHP_RULES}`,
  '- PHP runs only in .php files: when the instruction needs PHP and the current file is .html, create the page as a .php file (the complete page) instead of putting PHP in the .html file.',
  'Project files, the current file and attachments follow the instruction as reference.',
].join('\n');

const FIX_ACTIONS = {
  setApiKey: { label: 'Set API Key', command: 'workflowOptimizer.setApiKey' },
  selectModel: { label: 'Select Model', command: 'workflowOptimizer.selectModel' },
} as const;

/** A Preview first proposal waiting for Apply or Redo. */
let activePreview: InlinePreview | undefined;
/** Automatic: the answer being written into the editor. */
let activeLive: LiveAnswer | undefined;
/** Automatic: the last written answer, still offered for Undo and Redo. */
let lastChange: InlinePreview | undefined;

interface EnhanceRequest {
  doc: vscode.TextDocument;
  /** The selection; updated after a Redo restored the original code. */
  selection: vscode.Range;
  original: string;
  instruction: string;
  /** The folder Workflow Enhancer may read and write; undefined: only the current file. */
  folder: vscode.Uri | undefined;
}

function userMessage(req: EnhanceRequest, context: string, rejected?: string): string {
  const { doc, selection, original, instruction, folder } = req;
  const lines = [`Language: ${doc.languageId}`];
  if (folder) {
    const name = isInside(folder, doc.uri) ? relativePath(folder, doc.uri) : path.basename(doc.uri.fsPath);
    lines.push(`Current file: ${name}`);
  }
  lines.push(`Instruction: ${instruction}`, '');
  lines.push(selection.isEmpty
    ? `Nothing is selected; the cursor is at line ${selection.start.line + 1}, column ${selection.start.character + 1}.`
    : `Selected code:\n${original}`);
  if (context) lines.push('', context);
  if (rejected !== undefined) {
    lines.push('', `The user rejected this previous answer:\n${rejected}\n\nFollow the same instruction again and produce a different, improved answer.`);
  }
  return lines.join('\n');
}

/**
 * Asks the provider; `rejected` is the previous answer when the user pressed Redo. With `live`, the answer is
 * written into the editor while it arrives. A failed or empty response puts the original code back and offers
 * Retry (and a fix such as Set API Key when one applies).
 */
async function requestAnswer(req: EnhanceRequest, rejected?: string, live?: LiveAnswer): Promise<{ answer: EnhancerAnswer; raw: string } | undefined> {
  for (;;) {
    let failure: string;
    let cause: unknown;
    let fix: (typeof FIX_ACTIONS)[keyof typeof FIX_ACTIONS] | undefined;
    try {
      const s = settings(req.doc);
      const context = await buildContext(req.doc, req.selection, req.folder, s.contextLimit);
      if (context.warnings.length) void vscode.window.showWarningMessage(`Workflow Enhancer: ${context.warnings.join(' ')}`);
      const answer = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: rejected === undefined ? 'Workflow Enhancer' : 'Workflow Enhancer (new attempt)',
          cancellable: true,
        },
        (progress, token) => {
          const watch = progressReporter(progress);
          return completeForEnhancer({
            system: req.folder ? FOLDER_PROMPT : SINGLE_FILE_PROMPT,
            user: userMessage(req, context.text, rejected),
            temperature: rejected === undefined ? 0.2 : 0.7,
            onText: (chars, text) => {
              watch.received(chars);
              live?.push(text);
            },
          }, token, s).finally(watch.stop);
        },
      );
      if (answer.limited.length) {
        const names = answer.limited.map(p => PROVIDER_LABELS[p]).join(', ');
        vscode.window.setStatusBarMessage(`Workflow Enhancer: ${names} reached the usage limit, ${PROVIDER_LABELS[answer.provider]} answered.`, 8000);
      }
      const parsed = parseAnswer(answer.text);
      if (parsed.selection !== undefined || parsed.files.length) return { answer: parsed, raw: answer.text };
      failure = 'Workflow Enhancer received an empty response.';
      cause = failure;
    } catch (err) {
      if (err instanceof vscode.CancellationError) return undefined;
      failure = `Workflow Enhancer failed: ${errorMessage(err)}`;
      cause = err;
      if (err instanceof AiError && err.fix) fix = FIX_ACTIONS[err.fix];
    }

    // The code written so far goes away before the error is shown, so a Retry starts from the original again.
    if (live) {
      await live.reset();
      req.selection = live.selection;
    }
    const entry = recordError('Workflow Enhancer', cause, req.doc);
    // A suggested fix (Set API Key, Select Model) is a settings problem, not one for the author.
    const choice = await vscode.window.showErrorMessage(failure, 'Retry', ...(fix ? [fix.label] : reportButton()));
    if (choice === 'Retry') continue;
    if (fix && choice === fix.label) void vscode.commands.executeCommand(fix.command);
    if (choice === SEND_REPORT) void sendReport(entry);
    return undefined;
  }
}

// ---------- Instruction box ----------

const ATTACH_BUTTON: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('attach'), tooltip: 'Attach files (PDF, TXT, …)' };
const FOLDER_BUTTON: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('folder'), tooltip: 'Folder access' };

const usableFolder = (doc: vscode.TextDocument): vscode.Uri | undefined => {
  const folder = allowedFolder();
  return folder && (doc.uri.scheme !== 'file' || isInside(folder, doc.uri)) ? folder : undefined;
};

function instructionPrompt(doc: vscode.TextDocument, hasSelection: boolean): string {
  const folder = usableFolder(doc);
  const context = [
    folder ? `Folder "${folderName(folder)}": read & write` : 'This file only',
    attachments().length ? `Attached: ${attachments().map(attachmentName).join(', ')}` : '',
  ].filter(Boolean).join(' · ');
  return `Describe the change to ${hasSelection ? 'the selected code' : 'make at the cursor'}. ${context}`;
}

type BoxResult = { accepted: boolean; value: string; button?: vscode.QuickInputButton } | undefined;

/** The instruction box; its buttons manage attachments and folder access and then bring the box back. */
async function askInstruction(doc: vscode.TextDocument, hasSelection: boolean): Promise<string | undefined> {
  let value = '@';
  for (;;) {
    const result = await new Promise<BoxResult>(resolve => {
      const box = vscode.window.createInputBox();
      let settled = false;
      const finish = (r: BoxResult): void => {
        if (settled) return;
        settled = true;
        resolve(r);
        box.dispose();
      };
      const hasText = (v: string): boolean => v.replace(/^\s*@/, '').trim().length > 0;
      // Shown only after an empty Enter, so the prompt line with the folder and attachments stays visible.
      box.title = 'Workflow Enhancer';
      box.prompt = instructionPrompt(doc, hasSelection);
      box.placeholder = '@convert this layout to flexbox';
      box.value = value;
      box.valueSelection = [value.length, value.length];
      box.ignoreFocusOut = true;
      box.buttons = [ATTACH_BUTTON, FOLDER_BUTTON];
      box.onDidChangeValue(v => {
        if (hasText(v)) box.validationMessage = undefined;
      });
      box.onDidAccept(() => {
        if (hasText(box.value)) finish({ accepted: true, value: box.value });
        else box.validationMessage = 'Type an instruction after "@".';
      });
      box.onDidTriggerButton(button => finish({ accepted: false, value: box.value, button }));
      box.onDidHide(() => finish(undefined));
      box.show();
    });
    if (!result) return undefined;
    if (result.accepted) return result.value;
    value = result.value;
    if (result.button === ATTACH_BUTTON) await manageAttachments();
    else await folderAccessCommand();
  }
}

// ---------- Applying ----------

/** Selection-only answers: the proposal is shown in place; Apply keeps it, Redo asks again. */
async function previewSelection(req: EnhanceRequest, proposed: string, attempt: number): Promise<'done' | 'redo'> {
  const { doc } = req;
  if (attempt === 1 && (await vscode.window.showInformationMessage('Do you want to apply the changes?', 'Preview', 'Dismiss')) !== 'Preview') return 'done';
  if (doc.isClosed || doc.getText(req.selection) !== req.original) {
    void vscode.window.showWarningMessage('The selected code changed while Workflow Enhancer was working. Nothing was changed.');
    return 'done';
  }
  const preview = await InlinePreview.show(doc, req.selection, req.original, proposed);
  if (!preview) {
    void vscode.window.showErrorMessage('Could not show the preview in the document.');
    return 'done';
  }
  activePreview = preview;
  preview.reveal();

  const choice = await vscode.window.showInformationMessage(
    attempt === 1 ? 'Previewing the changes in the editor. Apply them?' : `Previewing attempt ${attempt}. Apply it?`,
    'Apply',
    'Redo',
  );
  if (!preview.isActive) return 'done'; // Replaced by a newer request or the document was closed.
  if (choice === 'Apply') {
    preview.accept();
    activePreview = undefined;
    return 'done';
  }
  // Redo or a closed notification: put the original code back first.
  const restored = await preview.revert();
  activePreview = undefined;
  if (!restored) {
    void vscode.window.showInformationMessage('You edited the previewed code, so it was kept as is.');
    return 'done';
  }
  req.selection = restored;
  return choice === 'Redo' ? 'redo' : 'done';
}

/**
 * Automatic: the answer was written into the editor while it arrived. It is kept; Undo puts the original back
 * and Redo asks again (Ctrl+Z also restores the original, in one step).
 */
async function finishLive(req: EnhanceRequest, live: LiveAnswer, proposed: string): Promise<'done' | 'redo'> {
  const { outcome, preview } = await live.finish(proposed);
  if (outcome === 'discarded') return 'done';
  if (outcome === 'changed') {
    void vscode.window.showWarningMessage('The selected code changed while Workflow Enhancer was working. Nothing was changed.');
    return 'done';
  }
  if (outcome === 'edited' || !preview) {
    void vscode.window.showInformationMessage('You edited the code while Workflow Enhancer was writing it, so it stopped there and your edits were kept.');
    return 'done';
  }
  preview.settle();
  lastChange = preview;
  const choice = await vscode.window.showInformationMessage('Workflow Enhancer changed the code.', 'Undo', 'Redo');
  if (lastChange === preview) lastChange = undefined;
  if (!preview.isActive) return 'done'; // A newer request took over, or the document was closed.
  if (choice !== 'Undo' && choice !== 'Redo') {
    preview.accept();
    return 'done';
  }
  const restored = await preview.revert();
  if (!restored) {
    void vscode.window.showInformationMessage('You edited the changed code, so it was kept as is.');
    return 'done';
  }
  req.selection = restored;
  return choice === 'Redo' ? 'redo' : 'done';
}

/**
 * Automatic: an answer that writes files (a new styl.css, the page with its <link>, …) is written at once: new
 * files are created and changed ones overwritten. Undo deletes the created files and restores the others; Redo
 * does that and asks again.
 */
async function applyAutomatically(req: EnhanceRequest, changes: FileChange[]): Promise<'done' | 'redo'> {
  const { doc } = req;
  if (doc.isClosed || (changes.some(c => c.kind === 'selection') && doc.getText(req.selection) !== req.original)) {
    void vscode.window.showWarningMessage('The selected code changed while Workflow Enhancer was working. Nothing was changed.');
    return 'done';
  }
  const applied = await applyWithUndo(changes, doc, req.selection);
  if (!applied) {
    void vscode.window.showErrorMessage('Workflow Enhancer could not write the changes.');
    return 'done';
  }
  const choice = await vscode.window.showInformationMessage(`Workflow Enhancer ${describeChanges(changes)}.`, 'Undo', 'Redo');
  if (choice !== 'Undo' && choice !== 'Redo') return 'done';
  const kept = await undoApplied(applied);
  if (kept.length) {
    void vscode.window.showInformationMessage(`You edited ${kept.join(', ')} after the change, so ${kept.length === 1 ? 'it was' : 'they were'} kept as is. The other changes were undone.`);
    return 'done';
  }
  return choice === 'Redo' ? 'redo' : 'done';
}

/** Answers that write files: shown in the changes editor; Apply writes them all, Redo asks again. */
async function reviewFiles(req: EnhanceRequest, changes: FileChange[]): Promise<'done' | 'redo'> {
  const count = `${changes.length} file${changes.length === 1 ? '' : 's'}`;
  await showChanges(changes, req.doc, req.selection);
  const choice = await vscode.window.showInformationMessage(
    `Workflow Enhancer proposes changes to ${count}: ${changes.map(c => c.label).join(', ')}. Apply them?`,
    'Apply',
    'Redo',
  );
  await closeChanges();
  // The changes editor may have taken the place of the file's preview tab.
  if (!req.doc.isClosed && !vscode.window.visibleTextEditors.some(e => e.document === req.doc)) {
    await vscode.window.showTextDocument(req.doc, { selection: req.selection, preview: false });
  }
  if (choice === 'Redo') return 'redo';
  if (choice !== 'Apply') return 'done';
  if (changes.some(c => c.kind === 'selection') && (req.doc.isClosed || req.doc.getText(req.selection) !== req.original)) {
    void vscode.window.showWarningMessage('The selected code changed while Workflow Enhancer was working. Nothing was changed.');
    return 'done';
  }
  if (await applyChanges(changes, req.doc, req.selection)) {
    void vscode.window.showInformationMessage(`Workflow Enhancer changed ${count}.`);
  } else {
    void vscode.window.showErrorMessage('Workflow Enhancer could not write the changes.');
  }
  return 'done';
}

/** `preset` (e.g. from a keybinding's "args") skips the instruction prompt. */
const PHP_OPEN = /<\?(?:php\b|=)/i;

/** PHP put in an .html page is sent to the browser as text instead of running: say so before it is applied. */
function warnPhpInHtml(req: EnhanceRequest, answer: EnhancerAnswer): void {
  const pages = answer.files.filter(f => /\.html?$/i.test(f.path) && PHP_OPEN.test(f.content)).map(f => path.posix.basename(f.path.replace(/\\/g, '/')));
  if (/\.html?$/i.test(req.doc.uri.path) && answer.selection !== undefined && PHP_OPEN.test(answer.selection)) {
    pages.unshift(path.posix.basename(req.doc.uri.path));
  }
  if (!pages.length) return;
  void vscode.window.showWarningMessage(
    `PHP in ${[...new Set(pages)].join(', ')} will not run: save the page as .php and open it through a PHP server (for example XAMPP's Apache).`,
  );
}

/**
 * Keeps the progress notification alive while a model works: seconds waited until the answer starts (thinking
 * models can be quiet for a minute or more), then the characters received.
 */
function progressReporter(progress: vscode.Progress<{ message?: string }>): { received: (chars: number) => void; stop: () => void } {
  const started = Date.now();
  let chars = 0;
  const show = (): void => {
    const seconds = Math.round((Date.now() - started) / 1000);
    const message = chars
      ? `receiving the answer… ${chars.toLocaleString('en-US')} characters`
      : `waiting for the answer… ${seconds} s${seconds >= 20 ? ' (models that think first can take a few minutes)' : ''}`;
    progress.report({ message });
  };
  show();
  const timer = setInterval(show, 1000);
  return {
    received: n => {
      chars = n;
    },
    stop: () => clearInterval(timer),
  };
}

export async function enhanceSelectionCommand(preset?: unknown): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const doc = editor.document;
  if (!isEnabled(doc)) {
    void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
    return;
  }
  if (isExamActive()) {
    void vscode.window.showWarningMessage(EXAM_AI_OFF);
    return;
  }
  if (!settings(doc).enableEnhancer) {
    if ((await vscode.window.showWarningMessage('Workflow Enhancer is disabled.', 'Enable')) === 'Enable') {
      await updateSetting('enableEnhancer', true);
    }
    return;
  }
  // Only one preview at a time: discard an unfinished one before reading the selection. A written answer stays.
  if (activePreview?.isActive) await activePreview.revert();
  activePreview = undefined;
  await activeLive?.discard();
  activeLive = undefined;
  lastChange?.accept();
  lastChange = undefined;

  const selection = editor.selection;
  const original = doc.getText(selection);
  await ensureFolderAccess(doc);
  const input = typeof preset === 'string' && preset.replace(/^\s*@/, '').trim() ? preset : await askInstruction(doc, !selection.isEmpty);
  if (input === undefined) return;
  const req: EnhanceRequest = {
    doc,
    selection,
    original,
    instruction: input.replace(/^\s*@/, '').trim(),
    // Read after the box: its folder button may have changed access.
    folder: usableFolder(doc),
  };

  const automatic = settings(doc).enhancerApply === 'Automatic';
  let rejected: string | undefined;
  for (let attempt = 1; ; attempt++) {
    const live = automatic ? new LiveAnswer(doc, req.selection, req.original) : undefined;
    activeLive = live;
    const result = await requestAnswer(req, rejected, live).finally(() => {
      if (activeLive === live) activeLive = undefined;
    });
    if (!result || doc.isClosed) {
      await live?.discard();
      return;
    }
    const { answer, raw } = result;
    rejected = raw;
    warnPhpInHtml(req, answer);

    if (req.folder) {
      const planned = await planChanges(answer, doc, req.original, req.folder);
      if (planned.refused.length) {
        void vscode.window.showWarningMessage(`Workflow Enhancer skipped files outside "${folderName(req.folder)}": ${planned.refused.join(', ')}.`);
      }
      if (planned.changes.some(c => c.kind !== 'selection')) {
        // Every change is written together (or shown in the changes editor), from the original code.
        if (live) {
          await live.discard();
          req.selection = live.selection;
        }
        const next = live ? await applyAutomatically(req, planned.changes) : await reviewFiles(req, planned.changes);
        if (next === 'redo') continue;
        return;
      }
    } else if (answer.files.length) {
      const choice = await vscode.window.showWarningMessage(
        `Workflow Enhancer wanted to write ${answer.files.map(f => f.path).join(', ')}, but it may only change this file. Allow folder access and try again.`,
        'Folder Access',
      );
      if (choice === 'Folder Access') await folderAccessCommand();
      if (answer.selection === undefined) return;
    }

    if (answer.selection === undefined || normalizeEol(answer.selection) === normalizeEol(req.original)) {
      await live?.discard();
      void vscode.window.showInformationMessage('Workflow Enhancer proposed no changes.');
      return;
    }
    // Keep the selection's trailing line break so the next line is not joined onto the result.
    const proposed = answer.selection.replace(/^(?:\r?\n)+|\s+$/g, '') + (/\r?\n[ \t]*$/.exec(req.original)?.[0] ?? '');
    const next = live ? await finishLive(req, live, proposed) : await previewSelection(req, proposed, attempt);
    if (next !== 'redo') return;
  }
}
