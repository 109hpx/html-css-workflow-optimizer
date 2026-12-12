import * as vscode from 'vscode';
import { guardedEdit, isApplyingEdit, isEnabled, isMarkupLanguage } from '../config';
import { maskPhp } from '../sync/htmlParse';

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const WRAP_TAGS = new Set(['b', 'strong', 's', 'i', 'u']);
const NAME_CHAR = /[\w:-]/;
const NAME_ONLY = /^[\w:-]*$/;
const MAX_TRACKED_LENGTH = 1_000_000;
// Anchored at the last "<": tag name, then attributes with properly quoted values, then ">" (rejects "/>").
const OPEN_TAG_AT_END = /^<([a-zA-Z][\w:-]*)(?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*\s*>$/;
// Any start/end tag; groups: 1 = "/" for end tags, 2 = name, 3 = "/" for self-closing.
const ANY_TAG = /<(\/?)([a-zA-Z][\w:-]*)[^<>]*?(\/?)>/g;

/** An opening-tag name being edited and the closing-tag name that must follow it (offsets in the live text). */
interface RenameLink {
  uri: string;
  openStart: number;
  openEnd: number;
  closeStart: number;
  closeName: string;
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
  private link: RenameLink | undefined;
  private syncing = false;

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
    if (!isMarkupLanguage(doc.languageId)) return;
    const text = doc.getText();
    if (text.length <= MAX_TRACKED_LENGTH) this.snapshots.set(doc.uri.toString(), text);
  }

  private onChange(e: vscode.TextDocumentChangeEvent): void {
    const doc = e.document;
    if (!isMarkupLanguage(doc.languageId) || e.contentChanges.length === 0) return;
    const key = doc.uri.toString();
    const previous = this.snapshots.get(key);
    const current = doc.getText();
    if (current.length > MAX_TRACKED_LENGTH) {
      this.snapshots.delete(key);
      return;
    }
    this.snapshots.set(key, current);

    if (previous === undefined) return;
    const editor = vscode.window.activeTextEditor;
    const ownEditor = editor?.document.uri.toString() === key ? editor : undefined;
    if (isApplyingEdit()) {
      // While one of our edits is in flight the user may keep typing. Our edits never touch the linked
      // opening name, so a change there is the user's and the link must follow it.
      const link = this.link;
      if (ownEditor && link?.uri === key && e.contentChanges.length === 1 && this.followLink(link, e.contentChanges[0])) {
        void this.syncLink(ownEditor);
      }
      return;
    }
    if (e.reason !== undefined || e.contentChanges.length !== 1 || !isEnabled(doc)) {
      this.link = undefined;
      return;
    }
    if (!ownEditor || ownEditor.selections.length !== 1) return;

    const change = e.contentChanges[0];
    // In PHP files only the HTML counts: PHP blocks are blanked (same offsets), so "$a->b" or "?>" never close a tag.
    const php = doc.languageId === 'php';
    if (change.text === '>' && change.rangeLength === 0) {
      const offset = change.rangeOffset + 1;
      const head = php ? maskPhp(current.slice(0, offset)) : current.slice(Math.max(0, offset - 4000), offset);
      void this.autoClose(ownEditor, offset, head.slice(-4000), doc.version);
    } else {
      this.mirrorRename(ownEditor, change, php ? maskPhp(previous) : previous);
    }
  }

  /** `head`: the text just before `offset`, ending with the typed ">". */
  private async autoClose(editor: vscode.TextEditor, offset: number, head: string, version: number): Promise<void> {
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

  private mirrorRename(editor: vscode.TextEditor, change: vscode.TextDocumentContentChangeEvent, old: string): void {
    const key = editor.document.uri.toString();
    if (this.link?.uri === key && this.followLink(this.link, change)) {
      void this.syncLink(editor);
      return;
    }
    this.link = undefined;

    const { rangeOffset: off, rangeLength: len, text: inserted } = change;
    if (!NAME_ONLY.test(inserted) || !NAME_ONLY.test(old.slice(off, off + len))) return;

    // Expand the edited range to the full tag name in the old text; it must directly follow "<".
    let start = off;
    while (start > 0 && NAME_CHAR.test(old[start - 1])) start--;
    let end = off + len;
    while (end < old.length && NAME_CHAR.test(old[end])) end++;
    if (start === 0 || old[start - 1] !== '<' || !/^[^<>]*>/.test(old.slice(end, end + 4000))) return;

    const oldName = old.slice(start, end);
    if (!oldName || VOID_TAGS.has(oldName.toLowerCase())) return;
    const closeStart = findClosingName(old, end, oldName);
    if (closeStart === undefined) return;
    const delta = inserted.length - len;
    this.link = { uri: key, openStart: start, openEnd: end + delta, closeStart: closeStart + delta, closeName: oldName };
    void this.syncLink(editor);
  }

  /** Moves the link along with a user edit; false when the edit is not a change of the linked opening name. */
  private followLink(link: RenameLink, change: vscode.TextDocumentContentChangeEvent): boolean {
    const { rangeOffset: off, rangeLength: len, text: inserted } = change;
    const delta = inserted.length - len;
    if (off >= link.openStart && off + len <= link.openEnd && NAME_ONLY.test(inserted)) {
      link.openEnd += delta;
      link.closeStart += delta;
      return true;
    }
    return false;
  }

  /**
   * Makes the closing name equal the opening name. Edits are rejected when the user typed in between,
   * so it re-reads the document and tries again until both names match.
   */
  private async syncLink(editor: vscode.TextEditor): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      for (let attempt = 0; attempt < 20; attempt++) {
        const link = this.link;
        const doc = editor.document;
        if (!link || doc.isClosed || doc.uri.toString() !== link.uri) return;
        const text = doc.getText();
        const name = text.slice(link.openStart, link.openEnd);
        const closeEnd = link.closeStart + link.closeName.length;
        const closeIntact = text.slice(link.closeStart - 2, link.closeStart) === '</'
          && text.slice(link.closeStart, closeEnd) === link.closeName
          && /^[\s>]/.test(text.slice(closeEnd, closeEnd + 1));
        if (!NAME_ONLY.test(name) || !closeIntact) {
          this.link = undefined;
          return;
        }
        if (name === link.closeName) return;
        const range = new vscode.Range(doc.positionAt(link.closeStart), doc.positionAt(closeEnd));
        const applied = await guardedEdit(() => editor.edit(b => b.replace(range, name), { undoStopBefore: false, undoStopAfter: false }));
        if (applied && this.link === link) link.closeName = name;
        else if (!applied) await new Promise(r => setTimeout(r, 15));
      }
    } finally {
      this.syncing = false;
    }
  }
}
