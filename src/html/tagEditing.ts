import * as vscode from 'vscode';
import { guardedEdit, isApplyingEdit, isEnabled } from '../config';

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const WRAP_TAGS = new Set(['b', 'strong', 's', 'i', 'u']);
const NAME_CHAR = /[\w:-]/;
const NAME_ONLY = /^[\w:-]*$/;
const MAX_TRACKED_LENGTH = 1_000_000;
// Anchored at the last "<": tag name, then attributes with properly quoted values, then ">" (rejects "/>").
const OPEN_TAG_AT_END = /^<([a-zA-Z][\w:-]*)(?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*\s*>$/;
// Any start/end tag; groups: 1 = "/" for end tags, 2 = name, 3 = "/" for self-closing.
const ANY_TAG = /<(\/?)([a-zA-Z][\w:-]*)[^<>]*?(\/?)>/g;

interface PendingLink {
  uri: string;
  openStart: number;
  closeStart: number;
}

/** Offset of the name of the end tag matching an open tag whose name ends at `from`. */
function findClosingName(text: string, from: number, name: string): number | undefined {
  const target = name.toLowerCase();
  const re = new RegExp(ANY_TAG.source, 'g');
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[2].toLowerCase() !== target) continue;
    if (m[1]) {
      if (--depth === 0) return m.index + 2;
    } else if (!m[3]) {
      depth++;
    }
  }
  return undefined;
}

/**
 * Auto-closes typed tags, wraps trailing text for inline formatting tags and mirrors
 * opening-tag renames onto the matching closing tag. Keeps a per-document snapshot because
 * change events only carry the new text.
 */
export class TagEditor implements vscode.Disposable {
  private readonly snapshots = new Map<string, string>();
  private readonly subscriptions: vscode.Disposable[];
  private pending: PendingLink | undefined;

  constructor() {
    vscode.workspace.textDocuments.forEach(d => this.track(d));
    this.subscriptions = [
      vscode.workspace.onDidOpenTextDocument(d => this.track(d)),
      vscode.workspace.onDidCloseTextDocument(d => this.snapshots.delete(d.uri.toString())),
      vscode.workspace.onDidChangeTextDocument(e => this.onChange(e)),
    ];
  }

  dispose(): void {
    this.subscriptions.forEach(s => s.dispose());
    this.snapshots.clear();
  }

  private track(doc: vscode.TextDocument): void {
    if (doc.languageId !== 'html') return;
    const text = doc.getText();
    if (text.length <= MAX_TRACKED_LENGTH) this.snapshots.set(doc.uri.toString(), text);
  }

  private onChange(e: vscode.TextDocumentChangeEvent): void {
    const doc = e.document;
    if (doc.languageId !== 'html' || e.contentChanges.length === 0) return;
    const key = doc.uri.toString();
    const previous = this.snapshots.get(key);
    const current = doc.getText();
    if (current.length > MAX_TRACKED_LENGTH) {
      this.snapshots.delete(key);
      return;
    }
    this.snapshots.set(key, current);

    if (previous === undefined || isApplyingEdit() || e.reason !== undefined || e.contentChanges.length !== 1 || !isEnabled(doc)) return;
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.toString() !== key || editor.selections.length !== 1) return;

    const change = e.contentChanges[0];
    if (change.text === '>' && change.rangeLength === 0) {
      void this.autoClose(editor, change.rangeOffset + 1, current, doc.version);
    } else {
      this.mirrorRename(editor, change, previous, current);
    }
  }

  private async autoClose(editor: vscode.TextEditor, offset: number, text: string, version: number): Promise<void> {
    const head = text.slice(Math.max(0, offset - 4000), offset);
    const lt = head.lastIndexOf('<');
    const match = lt < 0 ? null : OPEN_TAG_AT_END.exec(head.slice(lt));
    if (!match) return;
    const tag = match[1];
    const lower = tag.toLowerCase();
    if (VOID_TAGS.has(lower)) return;

    const doc = editor.document;
    const pos = doc.positionAt(offset);
    const rest = doc.lineAt(pos.line).text.slice(pos.character);
    if (rest.trimStart().toLowerCase().startsWith(`</${lower}`)) return;

    let insertAt = pos;
    if (WRAP_TAGS.has(lower)) {
      // Close at the end of the existing text segment: up to the next tag or end of line.
      const segment = rest.slice(0, rest.search(/<|$/)).replace(/\s+$/, '');
      if (segment.trim()) insertAt = pos.translate(0, segment.length);
    }

    if (doc.version !== version) return;
    const applied = await guardedEdit(() => editor.edit(b => b.insert(insertAt, `</${tag}>`)));
    if (applied && insertAt.isEqual(pos) && vscode.window.activeTextEditor === editor) {
      editor.selection = new vscode.Selection(pos, pos);
    }
  }

  private mirrorRename(editor: vscode.TextEditor, change: vscode.TextDocumentContentChangeEvent, old: string, text: string): void {
    const { rangeOffset: off, rangeLength: len, text: inserted } = change;
    if (!NAME_ONLY.test(inserted) || !NAME_ONLY.test(old.slice(off, off + len))) {
      this.pending = undefined;
      return;
    }

    // Expand the edited range to the full tag name in the old text; it must directly follow "<".
    let start = off;
    while (start > 0 && NAME_CHAR.test(old[start - 1])) start--;
    let end = off + len;
    while (end < old.length && NAME_CHAR.test(old[end])) end++;
    if (start === 0 || old[start - 1] !== '<' || !/^[^<>]*>/.test(old.slice(end, end + 4000))) return;

    const key = editor.document.uri.toString();
    const oldName = old.slice(start, end);
    const delta = inserted.length - len;
    const newName = text.slice(start, end + delta);

    let closeStart: number | undefined;
    if (oldName) {
      if (!VOID_TAGS.has(oldName.toLowerCase())) closeStart = findClosingName(old, end, oldName);
    } else if (this.pending?.uri === key && this.pending.openStart === start && old.startsWith('</>', this.pending.closeStart - 2)) {
      closeStart = this.pending.closeStart;
    }
    this.pending = undefined;
    if (closeStart === undefined || newName === oldName) return;

    const doc = editor.document;
    const target = closeStart + delta;
    const range = new vscode.Range(doc.positionAt(target), doc.positionAt(target + oldName.length));
    // An emptied name leaves "</>" behind; remember where it is so the next keystroke can refill it.
    if (!newName) this.pending = { uri: key, openStart: start, closeStart: target };
    void guardedEdit(() => editor.edit(b => b.replace(range, newName), { undoStopBefore: false, undoStopAfter: false }));
  }
}
