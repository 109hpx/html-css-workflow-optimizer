import * as vscode from 'vscode';
import { partialSelection } from './answerFormat';
import { InlinePreview, PreviewText } from './inlinePreview';

/** Time between two writes of the arriving answer into the editor. */
const WRITE_EVERY_MS = 80;

const WRITING: PreviewText = {
  label: '◆ Workflow Enhancer is writing… (Cancel in the notification)',
  hover: '**Original code** (restored when you cancel, or with Ctrl+Z or Undo afterwards)',
};

export type LiveOutcome = 'written' | 'changed' | 'edited' | 'discarded';

/**
 * Writes a Workflow Enhancer answer into the editor while it arrives: the selection (or the cursor position) is
 * replaced by the code received so far and highlighted. The whole answer is one undo step.
 */
export class LiveAnswer {
  private preview: InlinePreview | undefined;
  private latest: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<void> = Promise.resolve();
  /** The selected code changed or the user edited the arriving code: nothing more is written. */
  private stopped = false;
  private closed = false;
  /** A newer request took over: this answer is not written at all. */
  private discarded = false;

  constructor(
    private readonly doc: vscode.TextDocument,
    private range: vscode.Range,
    private readonly original: string,
  ) {}

  /** The line break that ends the selection stays after the written code, so the next line is not joined to it. */
  private withEnding(code: string): string {
    return code.replace(/^(?:\r?\n)+|\s+$/g, '') + (/\r?\n[ \t]*$/.exec(this.original)?.[0] ?? '');
  }

  /** Takes the whole answer received so far. */
  push(raw: string): void {
    if (this.stopped || this.closed) return;
    const code = partialSelection(raw);
    if (code === undefined) return;
    this.latest = this.withEnding(code);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.queue = this.queue.then(() => this.write());
    }, WRITE_EVERY_MS);
  }

  private async write(): Promise<void> {
    const code = this.latest;
    if (code === undefined || this.stopped || this.closed) return;
    if (!this.preview) {
      if (this.doc.isClosed || this.doc.getText(this.range) !== this.original) {
        this.stopped = true;
        return;
      }
      this.preview = await InlinePreview.show(this.doc, this.range, this.original, code, WRITING, true);
      if (!this.preview) this.stopped = true;
      else this.preview.reveal();
      return;
    }
    if (!(await this.preview.update(code))) this.stopped = true;
  }

  private async settleWrites(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.queue;
  }

  /**
   * Writes the complete answer and ends the undo step. 'changed': the selected code changed before anything was
   * written, so nothing was; 'edited': the user edited the arriving code, which is left as it is.
   */
  async finish(proposed: string): Promise<{ outcome: LiveOutcome; preview?: InlinePreview }> {
    await this.settleWrites();
    this.closed = true;
    if (this.discarded) return { outcome: 'discarded' };
    if (!this.preview) {
      if (this.doc.isClosed || this.doc.getText(this.range) !== this.original) return { outcome: 'changed' };
      const preview = await InlinePreview.show(this.doc, this.range, this.original, proposed, WRITING);
      return preview ? { outcome: 'written', preview } : { outcome: 'changed' };
    }
    if (!this.preview.isUntouched || !(await this.preview.update(proposed, true))) {
      this.preview.dispose();
      return { outcome: 'edited' };
    }
    return { outcome: 'written', preview: this.preview };
  }

  /**
   * Puts the original code back (after an error, a cancel, or an answer that also writes other files) and gets
   * ready for a new answer to the same request. Returns false when the user edited the code, which is kept.
   */
  async reset(): Promise<boolean> {
    await this.settleWrites();
    this.latest = undefined;
    const preview = this.preview;
    this.preview = undefined;
    if (!preview) return !this.stopped || this.doc.getText(this.range) === this.original;
    const restored = await preview.revert();
    if (!restored) {
      this.closed = true;
      return false;
    }
    this.range = restored;
    this.stopped = false;
    return true;
  }

  /** The range of the original code, for a request that goes on without writing live. */
  get selection(): vscode.Range {
    return this.range;
  }

  /** Stops writing for good and puts the original code back. */
  async discard(): Promise<void> {
    this.discarded = true;
    await this.reset();
    this.closed = true;
  }
}
