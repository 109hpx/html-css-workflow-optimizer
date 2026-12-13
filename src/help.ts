import * as vscode from 'vscode';
import { isEnabled } from './config';

interface HelpItem extends vscode.QuickPickItem {
  command?: string;
  args?: unknown[];
}

interface ContributedCommand {
  command: string;
  title: string;
}

interface ContributedKeybinding {
  command: string;
  key: string;
  mac?: string;
}

const IS_MAC = process.platform === 'darwin';
const KEY_NAMES: Readonly<Record<string, string>> = {
  ctrl: 'Ctrl',
  shift: 'Shift',
  alt: IS_MAC ? 'Option' : 'Alt',
  cmd: 'Cmd',
  meta: IS_MAC ? 'Cmd' : 'Win',
  space: 'Space',
  enter: 'Enter',
  tab: 'Tab',
};

/** "ctrl+shift+alt+r" → "Ctrl+Shift+Alt+R"; chords stay separated by a space. */
export function formatKey(key: string): string {
  return key
    .split(' ')
    .map(chord => chord.split('+').map(k => KEY_NAMES[k] ?? (k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1))).join('+'))
    .join(' ');
}

const DETAILS: Readonly<Record<string, string>> = {
  'workflowOptimizer.enhanceSelection': 'Select code first, type @instruction, then choose Preview, and Apply or Redo.',
  'workflowOptimizer.triggerInlineHelper': 'Show an inline suggestion at the cursor; Tab accepts it.',
  'workflowOptimizer.showShortcuts': 'Show this list.',
  'workflowOptimizer.startExamPractice': 'Pick a time limit and confirm: AI is off and a red countdown shows until you finish or the time runs out.',
  'workflowOptimizer.generateHtml': 'Table, list or page layout at the cursor (also in the editor\'s right-click menu).',
  'workflowOptimizer.generatePageLayout': 'Banner, panels and footer, with display: flex and widths in the page\'s stylesheet.',
};

const TYPING: readonly HelpItem[] = [
  { label: '@ + Enter', description: 'HTML, PHP', detail: 'On an otherwise empty line: insert the HTML5 page template.' },
  { label: '# + Enter', description: 'CSS', detail: 'On an otherwise empty line: insert the CSS base template (also inside an HTML <style> block).' },
  { label: 'Tag name + Enter', description: 'HTML, PHP', detail: 'div, img, input, form, ol, ul, hr, script: insert the snippet; Tab jumps to the next field.' },
  { label: '>', description: 'HTML, PHP', detail: 'Closes the tag you just opened (in PHP files outside <?php … ?>); after <b>, <strong>, <s>, <i> or <u> the text that follows is wrapped.' },
  { label: 'if(', description: 'JavaScript', detail: 'Alone on a line (also "else if("): insert if(… == …){ }; Tab moves between the two sides and the body.' },
  { label: 'for(', description: 'JavaScript', detail: 'Alone on a line: insert for (let i = 0; i < …; i++) { }; Tab moves from the limit to the body.' },
  { label: 'while(', description: 'JavaScript', detail: 'Alone on a line: insert while (i < 10) { … i++; }.' },
  { label: 'do while', description: 'JavaScript', detail: 'Alone on a line: insert do { … i++; } while (i < 10);.' },
  { label: 'switch(', description: 'JavaScript', detail: 'Alone on a line: insert switch (…) { case …: break; default: break; }.' },
  { label: "getElementById('", description: 'JavaScript', detail: "The page's ids are suggested inside the quotes (also querySelector('#…' / '.…') and getElementsByClassName)." },
  { label: 'getById, numberFromInput, onClick, randomInt…', description: 'JavaScript', detail: 'Exam snippets in the suggestion list (Ctrl+Space): DOM, input values, events, random numbers, arrays, timers.' },
  { label: 'mysqli, mysqliInsert, postValue…', description: 'PHP', detail: 'PHP templates in the suggestion list: connect, query, rows in a while loop, close; form values.' },
  { label: 'SELECT, INSERT INTO, CREATE TABLE…', description: 'SQL', detail: 'In .sql files and in PHP strings that hold SQL; the tables and columns of your .sql files are suggested after FROM, JOIN, SELECT, WHERE, SET.' },
  { label: IS_MAC ? 'Cmd+.' : 'Ctrl+.', description: 'HTML, CSS, JavaScript, PHP, SQL', detail: 'On a problem (underlined; listed in the Problems panel): show its quick fixes, for example Add lang="pl", Change to <div>, Change to "color", Add ";", Change to "getElementById", Change to $_POST[\'imie\'] or Change to "FROM". Anywhere in a file: fix all problems in this file at once, or see that there are none.' },
  { label: formatKey('alt+\\'), description: 'Inline helper', detail: 'Show inline suggestions (VS Code built-in); Tab accepts, Esc dismisses.' },
  { label: IS_MAC ? 'Cmd+S' : 'Ctrl+S', description: 'HTML, PHP', detail: 'Save: generates DOM handlers from <input> elements above an inline <script> and syncs ids and classes to CSS.' },
];

const separator = (label: string): HelpItem => ({ label, kind: vscode.QuickPickItemKind.Separator });

function buildItems(context: vscode.ExtensionContext): HelpItem[] {
  const contributes = context.extension.packageJSON?.contributes ?? {};
  const commands: ContributedCommand[] = contributes.commands ?? [];
  const keybindings: ContributedKeybinding[] = contributes.keybindings ?? [];
  const title = (id: string): string => commands.find(c => c.command === id)?.title ?? id;
  const bound = new Set(keybindings.map(k => k.command));

  const items: HelpItem[] = [];
  if (!isEnabled()) {
    items.push({
      label: '$(warning) Workflow Optimizer is disabled',
      detail: 'Open the workflowOptimizer.enable setting.',
      command: 'workbench.action.openSettings',
      args: ['workflowOptimizer.enable'],
    });
  }
  items.push(
    separator('Keyboard shortcuts'),
    ...keybindings.map(k => ({
      label: formatKey(IS_MAC && k.mac ? k.mac : k.key),
      description: title(k.command),
      detail: DETAILS[k.command],
      command: k.command === 'workflowOptimizer.showShortcuts' ? undefined : k.command,
    })),
    separator('While typing'),
    ...TYPING,
    separator('Commands without a shortcut (Ctrl+Shift+P)'),
    ...commands
      .filter(c => !bound.has(c.command))
      .map(c => ({ label: c.title, description: 'Workflow Optimizer', command: c.command })),
    separator(''),
    {
      label: '$(keyboard) Change shortcuts…',
      detail: 'Opens VS Code Keyboard Shortcuts filtered to this extension.',
      command: 'workbench.action.openGlobalKeybindings',
      args: [`@ext:${context.extension.id}`],
    },
  );
  return items;
}

/** Lists every shortcut and typing trigger; picking an entry runs its command. */
export async function showShortcutsCommand(context: vscode.ExtensionContext): Promise<void> {
  const picked = await vscode.window.showQuickPick(buildItems(context), {
    title: 'Workflow Optimizer: Keyboard Shortcuts',
    placeHolder: 'Default shortcuts. Pick an entry to run it.',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (picked?.command) await vscode.commands.executeCommand(picked.command, ...(picked.args ?? []));
}
