import * as vscode from 'vscode';
import { guardedEdit, isApplyingEdit } from '../config';

export const normalizeEol = (s: string): string => s.replace(/\r\n/g, '\n');

/**
 * Shows a Workflow Enhancer proposal in place: the selection is temporarily replaced and highlighted, the original code
 * is available in a hover, and revert() restores it. VS Code's public API cannot render ghost text that
 * deletes or replaces code, so this is the closest equivalent to an inline suggestion.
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
      contentText: '◆ Workflow Enhancer preview: Apply or Redo in the notification',
      color: new vscode.ThemeColor('editorCodeLens.foreground'),
      fontStyle: 'italic',
      margin: '0 0 0 2em',
    },
  });
  private readonly subscriptions: vscode.Disposable[];
  private touched = false;
  private disposed = false;

  private constructor(private readonly doc: vscode.TextDocument, private readonly original: string, private start: number, private end: number) {
    this.subscriptions = [
      vscode.workspace.onDidChangeTextDocument(e => this.onChange(e)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.render()),
      vscode.workspace.onDidCloseTextDocument(d => {
        if (d === this.doc) this.dispose();
      }),
    ];
    this.render();
  }

  /** Replaces `range` with `proposed` and starts tracking it. */
  static async show(doc: vscode.TextDocument, range: vscode.Range, original: string, proposed: string): Promise<InlinePreview | undefined> {
    const start = doc.offsetAt(range.start);
    const replacedLength = doc.offsetAt(range.end) - start;
    const lengthBefore = doc.getText().length;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, range, proposed);
    if (!(await guardedEdit(() => vscode.workspace.applyEdit(edit)))) return undefined;
    // EOLs are normalized on insert, so measure the inserted length from the document itself.
    const end = start + replacedLength + doc.getText().length - lengthBefore;
    return new InlinePreview(doc, original, start, end);
  }

  get isActive(): boolean {
    return !this.disposed;
  }

  private get range(): vscode.Range {
    return new vscode.Range(this.doc.positionAt(this.start), this.doc.positionAt(this.end));
  }

  reveal(): void {
    vscode.window.visibleTextEditors
      .find(e => e.document === this.doc)
      ?.revealRange(this.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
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
    const text = this.doc.getText();
    // A trailing line break must not highlight the following line.
    let visualEnd = this.end;
    if (visualEnd > this.start && text[visualEnd - 1] === '\n') visualEnd -= text[visualEnd - 2] === '\r' ? 2 : 1;
    const startPos = this.doc.positionAt(this.start);
    const endPos = this.doc.positionAt(Math.max(this.start, visualEnd));
    const hoverMessage = new vscode.MarkdownString('**Original code** (restored on Redo or when the notification is closed)')
      .appendCodeblock(this.original, this.doc.languageId);
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document !== this.doc) continue;
      editor.setDecorations(this.body, [{ range: new vscode.Range(startPos, endPos), hoverMessage }]);
      editor.setDecorations(this.label, [{ range: new vscode.Range(endPos, endPos) }]);
    }
  }
}
