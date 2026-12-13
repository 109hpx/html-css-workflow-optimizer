import * as path from 'path';
import * as vscode from 'vscode';
import { checkWorkspacePages } from '../check/pageCheck';

const STATE_KEY = 'examPractice';
const MINUTE = 60_000;
/** Warnings while the time runs out, in minutes left (smallest first: the nearest one is shown). */
const REMINDERS = [1, 5, 10, 30];

interface ExamState {
  startedAt: number;
  durationMs: number;
  /** Reminders already shown (minutes left), so a reload does not repeat them. */
  reminded: number[];
}

let state: ExamState | undefined;
const changed = new vscode.EventEmitter<void>();

/** True while exam practice runs: Workflow Enhancer and inline suggestions are off. */
export const isExamActive = (): boolean => state !== undefined;
export const onDidChangeExam = changed.event;

export const EXAM_AI_OFF = 'Exam practice is running: Workflow Enhancer and inline suggestions are off until you finish it.';

const clock = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

const DURATIONS: (vscode.QuickPickItem & { minutes?: number })[] = [
  { label: '150 minutes', description: 'INF.03 practical part', minutes: 150 },
  { label: '60 minutes', description: 'INF.03 written part', minutes: 60 },
  { label: '90 minutes', minutes: 90 },
  { label: '120 minutes', minutes: 120 },
  { label: 'Custom…', description: 'type the number of minutes' },
];

/**
 * Exam practice: a countdown in a red status bar item on the far left, with Workflow Enhancer and inline
 * suggestions off. It is started only from the Command Palette, through a duration picker and a modal
 * confirmation, and it survives a reload of VS Code. Finishing (or the time running out) shows how many
 * problems the page check still finds in every HTML and PHP page.
 */
export class ExamMode implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('workflowOptimizer.examPractice', vscode.StatusBarAlignment.Left, 100_000);
  private timer: ReturnType<typeof setInterval> | undefined;
  private finishing = false;
  private readonly disposables: vscode.Disposable[];

  constructor(private readonly memento: vscode.Memento) {
    this.item.name = 'Exam Practice';
    this.item.command = 'workflowOptimizer.examPracticeMenu';
    this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    this.disposables = [
      this.item,
      vscode.commands.registerCommand('workflowOptimizer.startExamPractice', () => this.start()),
      vscode.commands.registerCommand('workflowOptimizer.examPracticeMenu', () => this.menu()),
    ];
    const saved = memento.get<ExamState>(STATE_KEY);
    if (saved && typeof saved.startedAt === 'number' && typeof saved.durationMs === 'number') {
      state = { ...saved, reminded: Array.isArray(saved.reminded) ? saved.reminded : [] };
      changed.fire();
      this.run();
    }
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    vscode.Disposable.from(...this.disposables).dispose();
  }

  private left(): number {
    return state ? state.startedAt + state.durationMs - Date.now() : 0;
  }

  private async start(): Promise<void> {
    if (state) {
      const choice = await vscode.window.showInformationMessage(`Exam practice is already running: ${clock(this.left())} left.`, 'Finish Now');
      if (choice === 'Finish Now') await this.finish(true);
      return;
    }
    const picked = await vscode.window.showQuickPick(DURATIONS, {
      title: 'Start Exam Practice (1/2): how long?',
      placeHolder: 'Pick the time limit',
    });
    if (!picked) return;
    let minutes = picked.minutes;
    if (minutes === undefined) {
      const typed = await vscode.window.showInputBox({
        title: 'Start Exam Practice: time limit',
        prompt: 'Minutes (5 to 300)',
        value: '150',
        validateInput: v => (/^\d+$/.test(v.trim()) && Number(v) >= 5 && Number(v) <= 300 ? undefined : 'Type a whole number from 5 to 300.'),
      });
      if (typed === undefined) return;
      minutes = Number(typed);
    }
    const confirm = await vscode.window.showWarningMessage(
      `Start exam practice for ${minutes} minutes?`,
      {
        modal: true,
        detail:
          'Workflow Enhancer and inline AI suggestions stay off until you finish it or the time runs out, even if VS Code is restarted. ' +
          'Templates, auto-closing and the page check keep working, as they are part of the editor you would use at the exam.\n\n' +
          "VS Code's own chat is not turned off by this extension: do not use it during practice.",
      },
      'Start Exam Practice',
    );
    if (confirm !== 'Start Exam Practice') return;
    state = { startedAt: Date.now(), durationMs: minutes * MINUTE, reminded: REMINDERS.filter(r => r >= minutes!) };
    await this.save();
    changed.fire();
    this.run();
    void vscode.window.showWarningMessage(`Exam practice started: ${minutes} minutes. AI is off. Good luck!`);
  }

  private run(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), 1000);
    void this.tick();
    this.item.show();
  }

  private async tick(): Promise<void> {
    if (!state) return;
    const left = this.left();
    if (left <= 0) {
      await this.finish(false);
      return;
    }
    const urgent = left <= 5 * MINUTE;
    this.item.text = `$(${urgent ? 'alert' : 'mortar-board'}) EXAM PRACTICE ${clock(left)} LEFT · AI OFF`;
    this.item.tooltip = new vscode.MarkdownString(
      `**Exam practice** — ${clock(Date.now() - state.startedAt)} used of ${clock(state.durationMs)}.\n\n` +
      'Workflow Enhancer and inline suggestions are off.\n\nClick for the summary or to finish.',
    );
    const due = REMINDERS.find(r => left <= r * MINUTE && !state!.reminded.includes(r));
    if (due !== undefined) {
      state.reminded = [...new Set([...state.reminded, ...REMINDERS.filter(r => r >= due)])];
      await this.save();
      void vscode.window.showWarningMessage(`Exam practice: ${due} minute${due === 1 ? '' : 's'} left.`);
    }
  }

  private async menu(): Promise<void> {
    if (!state) return;
    const items: (vscode.QuickPickItem & { run: () => Promise<void> })[] = [
      { label: '$(checklist) Check my pages now', description: 'problems left, without finishing', run: () => this.showSummary('Exam practice: progress check') },
      { label: '$(debug-stop) Finish exam practice…', description: `${clock(this.left())} left`, run: () => this.finish(true) },
    ];
    const picked = await vscode.window.showQuickPick(items, { title: `Exam practice — ${clock(this.left())} left` });
    await picked?.run();
  }

  /** Ends the practice; `asked` means the user chose to finish early, which needs a confirmation. */
  private async finish(asked: boolean): Promise<void> {
    if (!state || this.finishing) return;
    this.finishing = true;
    try {
      if (asked) {
        const confirm = await vscode.window.showWarningMessage(
          `Finish exam practice now? ${clock(this.left())} left.`,
          { modal: true, detail: 'AI features come back on and you see how many problems your pages still have.' },
          'Finish',
        );
        if (confirm !== 'Finish' || !state) return;
      }
      const used = Math.min(Date.now() - state.startedAt, state.durationMs);
      const limit = state.durationMs;
      state = undefined;
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
      this.item.hide();
      await this.save();
      changed.fire();
      await this.showSummary(asked ? 'Exam practice finished' : 'Time is up: exam practice finished', `Time used: ${clock(used)} of ${clock(limit)}.`);
    } finally {
      this.finishing = false;
    }
  }

  private async showSummary(title: string, time?: string): Promise<void> {
    const reports = await checkWorkspacePages();
    const withProblems = reports.filter(r => r.errors + r.warnings > 0);
    const errors = reports.reduce((n, r) => n + r.errors, 0);
    const warnings = reports.reduce((n, r) => n + r.warnings, 0);
    const name = (uri: vscode.Uri): string => vscode.workspace.asRelativePath(uri, false) || path.basename(uri.fsPath);
    const lines = [
      ...(time ? [time] : []),
      reports.length
        ? `Files checked: ${reports.length}. Problems left: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}.`
        : 'No HTML, PHP, JavaScript, CSS or SQL files were found in the open folder.',
      ...withProblems.map(r => `• ${name(r.uri)}: ${r.errors} error${r.errors === 1 ? '' : 's'}, ${r.warnings} warning${r.warnings === 1 ? '' : 's'}`),
      ...(reports.length && !withProblems.length ? ['Every page passes the page check.'] : []),
    ];
    const open = withProblems.length ? 'Open Pages With Problems' : undefined;
    const choice = await vscode.window.showInformationMessage(title, { modal: true, detail: lines.join('\n') }, ...(open ? [open] : []));
    if (choice && choice === open) {
      for (const r of withProblems.slice(0, 10)) await vscode.window.showTextDocument(r.uri, { preview: false, preserveFocus: true });
      await vscode.commands.executeCommand('workbench.actions.view.problems');
    }
  }

  private save(): Thenable<void> {
    return this.memento.update(STATE_KEY, state);
  }
}
