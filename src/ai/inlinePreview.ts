import * as vscode from 'vscode';
import { guardedEdit, isApplyingEdit } from '../config';

export const normalizeEol = (s: string): string => s.replace(/\r\n/g, '\n');

export interface PreviewText {
  /** Shown after the last line of the previewed code. */
  label: string;
  /** Shown above the original code in the hover. */
  hover: string;
}

export const PREVIEW_TEXT: PreviewText = {
  label: '◆ Workflow Enhancer preview: Apply or Redo in the notification',
  hover: '**Original code** (restored on Redo or when the notification is closed)',
};

/**
 * Shows a Workflow Enhancer proposal in place: the selection is temporarily replaced and highlighted, the original code
 * is available in a hover, and revert() restores it. VS Code's public API cannot render ghost text that
 * deletes or replaces code, so this is the closest equivalent to an inline suggestion.
 *
 * show() with `more` and update() replace the proposal while an answer is still arriving; together they are one
 * undo step, closed by the update() marked `last`, so one Ctrl+Z restores the original. settle() removes the
 * highlight and keeps tracking the code for revert().
 */
export class InlinePreview implements vscode.Disposable {
  private readonly body = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('diffEditor.insertedLineBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.addedForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });
  private readonly label = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor('editorCodeLens.foreground'),
      fontStyle: 'italic',
      margin: '0 0 0 2em',
    },
  });
  private readonly subscriptions: vscode.Disposable[];
  private touched = false;
  private disposed = false;
  private settled = false;

  private constructor(
    private readonly doc: vscode.TextDocument,
    private readonly original: string,
    private start: number,
    private end: number,
    private text: PreviewText,
  ) {
    this.subscriptions = [
      vscode.workspace.onDidChangeTextDocument(e => this.onChange(e)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.render()),
      vscode.workspace.onDidCloseTextDocument(d => {
        if (d === this.doc) this.dispose();
      }),
    ];
    this.render();
  }

  /** Replaces `range` with `proposed` and starts tracking it; `more`: update() calls follow in the same undo step. */
  static async show(
    doc: vscode.TextDocument,
    range: vscode.Range,
    original: string,
    proposed: string,
    text: PreviewText = PREVIEW_TEXT,
    more = false,
  ): Promise<InlinePreview | undefined> {
    const start = doc.offsetAt(range.start);
    const end = await replaceIn(doc, range, proposed, true, !more);
    return end === undefined ? undefined : new InlinePreview(doc, original, start, end, text);
  }

  get isActive(): boolean {
    return !this.disposed;
  }

  /** False after the user edited the previewed code, which then stays as it is. */
  get isUntouched(): boolean {
    return !this.disposed && !this.touched;
  }

  private get range(): vscode.Range {
    return new vscode.Range(this.doc.positionAt(this.start), this.doc.positionAt(this.end));
  }

  /** The previewed code as it is in the document now. */
  get currentText(): string {
    return this.doc.getText(this.range);
  }

  reveal(): void {
    vscode.window.visibleTextEditors
      .find(e => e.document === this.doc)
      ?.revealRange(this.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  /**
   * Shows `proposed` instead of the current proposal; `last` ends the undo step (the edit is made even when the
   * text is the same, to carry the undo stop). False once the user edited the proposal or the document closed.
   */
  async update(proposed: string, last = false): Promise<boolean> {
    if (!this.isUntouched || this.doc.isClosed) return false;
    if (last || normalizeEol(this.currentText) !== normalizeEol(proposed)) {
      const end = await replaceIn(this.doc, this.range, proposed, false, last);
      if (end === undefined) return false;
      this.end = end;
    }
    this.render();
    return true;
  }

  /** Removes the highlight; the code is kept and still tracked for revert(). */
  settle(): void {
    this.settled = true;
    this.render();
  }

  /** Keeps the previewed code as a normal edit (one Ctrl+Z still restores the original). */
  accept(): void {
    this.dispose();
  }

  /** Restores the original code and returns its range; undefined when the user edited the preview, which is kept. */
  async revert(): Promise<vscode.Range | undefined> {
    if (this.disposed || this.doc.isClosed) {
      this.dispose();
      return undefined;
    }
    const range = this.range;
    // Already back to the original, e.g. the user pressed Ctrl+Z.
    if (normalizeEol(this.doc.getText(range)) === normalizeEol(this.original)) {
      this.dispose();
      return range;
    }
    if (this.touched) {
      this.dispose();
      return undefined;
    }
    const start = this.start;
    const replacedLength = this.end - this.start;
    const lengthBefore = this.doc.getText().length;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(this.doc.uri, range, this.original);
    const applied = await guardedEdit(() => vscode.workspace.applyEdit(edit));
    this.dispose();
    if (!applied) return undefined;
    const end = start + replacedLength + this.doc.getText().length - lengthBefore;
    return new vscode.Range(this.doc.positionAt(start), this.doc.positionAt(end));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.body.dispose();
    this.label.dispose();
    this.subscriptions.forEach(s => s.dispose());
  }

  /** Keeps the tracked offsets in sync with user edits; edits inside the preview mark it as touched. */
  private onChange(e: vscode.TextDocumentChangeEvent): void {
    if (e.document !== this.doc || this.disposed || isApplyingEdit()) return;
    let start = this.start;
    let end = this.end;
    for (const c of e.contentChanges) {
      const delta = c.text.length - c.rangeLength;
      if (c.rangeOffset + c.rangeLength <= this.start) {
        start += delta;
        end += delta;
      } else if (c.rangeOffset < this.end) {
        this.touched = true;
        if (c.rangeOffset < this.start) start += c.rangeOffset - this.start;
        end += delta;
      }
    }
    this.start = Math.max(0, start);
    this.end = Math.max(this.start, end);
    this.render();
  }

  private render(): void {
    if (this.disposed) return;
    const editors = vscode.window.visibleTextEditors.filter(e => e.document === this.doc);
    if (this.settled) {
      for (const editor of editors) {
        editor.setDecorations(this.body, []);
        editor.setDecorations(this.label, []);
      }
      return;
    }
    const text = this.doc.getText();
    // A trailing line break must not highlight the following line.
    let visualEnd = this.end;
    if (visualEnd > this.start && text[visualEnd - 1] === '\n') visualEnd -= text[visualEnd - 2] === '\r' ? 2 : 1;
    const startPos = this.doc.positionAt(this.start);
    const endPos = this.doc.positionAt(Math.max(this.start, visualEnd));
    const hoverMessage = new vscode.MarkdownString(this.text.hover).appendCodeblock(this.original, this.doc.languageId);
    for (const editor of editors) {
      editor.setDecorations(this.body, [{ range: new vscode.Range(startPos, endPos), hoverMessage }]);
      editor.setDecorations(this.label, [{ range: new vscode.Range(endPos, endPos), renderOptions: { after: { contentText: this.text.label } } }]);
    }
  }
}

/**
 * Replaces `range` and returns the new end offset. In a visible editor the edits of one proposal form a single
 * undo step (an undo stop before the first and after the last); otherwise each is a workspace edit of its own.
 */
async function replaceIn(doc: vscode.TextDocument, range: vscode.Range, text: string, first: boolean, last: boolean): Promise<number | undefined> {
  const start = doc.offsetAt(range.start);
  const replacedLength = doc.offsetAt(range.end) - start;
  const lengthBefore = doc.getText().length;
  const editor = vscode.window.visibleTextEditors.find(e => e.document === doc);
  let applied = false;
  if (editor) {
    applied = await guardedEdit(() => editor.edit(b => b.replace(range, text), { undoStopBefore: first, undoStopAfter: last })).catch(() => false);
  }
  if (!applied) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, range, text);
    applied = await guardedEdit(() => vscode.workspace.applyEdit(edit));
  }
  // EOLs are normalized on insert, so measure the inserted length from the document itself.
  return applied ? start + replacedLength + doc.getText().length - lengthBefore : undefined;
}
