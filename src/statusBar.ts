import * as vscode from 'vscode';
import { AiProvider, EnhancerMode, PROVIDERS, PROVIDER_LABELS, Settings, isEnabled, setMode, setProvider, settings, updateSetting } from './config';
import { attachmentName, attachments, manageAttachments, onDidChangeAttachments } from './ai/attachments';
import { storedKey } from './ai/credentials';
import { effectiveFolder, folderAccessCommand, folderName, onDidChangeFolderAccess } from './ai/folderAccess';
import { FALLBACK_CHAIN, fallbackStatus, inlineProvider } from './ai/routing';
import { EXAM_AI_OFF, isExamActive, onDidChangeExam } from './exam/examMode';
import { reportsEnabled } from './errorReport';

const DIMMED = new vscode.ThemeColor('disabledForeground');

interface MenuItem extends vscode.QuickPickItem {
  /** Changes a value in place; the menu stays open and is redrawn. */
  toggle?: () => Promise<void>;
  /** Opens another picker or command; the menu closes first and reopens afterwards unless `close` is set. */
  open?: () => Thenable<unknown>;
  close?: boolean;
}

const onOff = (on: boolean): string => (on ? 'On' : 'Off');
const stateIcon = (on: boolean): string => (on ? '$(pass-filled)' : '$(circle-slash)');
const separator = (label: string): MenuItem => ({ label, kind: vscode.QuickPickItemKind.Separator });

async function keyState(provider: AiProvider): Promise<string> {
  if (provider === 'copilot') return 'no API key needed';
  if (provider === 'local') return 'API key optional';
  return (await storedKey(provider)) ? 'API key stored' : '$(warning) no API key';
}

const chainText = FALLBACK_CHAIN.map(p => PROVIDER_LABELS[p]).join(' → ');

/** Who does what in each mode, as shown in the mode picker and the tooltip. */
function modeSummary(mode: EnhancerMode, provider: AiProvider): string {
  const label = PROVIDER_LABELS[provider];
  if (mode === 'Select') return `${label} does Workflow Enhancer and inline suggestions`;
  if (mode === 'Hybrid') return `${label} does Workflow Enhancer · COP does inline suggestions`;
  return `${chainText}, switching when a usage limit is reached · COP does inline suggestions`;
}

const providerRole = (mode: EnhancerMode): string => (mode === 'Select' ? 'Selected provider' : 'Preferred provider');

/** A settings menu that stays open while values are toggled. */
function showMenu(title: string, build: () => Promise<MenuItem[]>): Promise<void> {
  const qp = vscode.window.createQuickPick<MenuItem>();
  qp.title = title;
  qp.placeholder = 'Pick a setting to change it';
  let pending: MenuItem | undefined;
  let busy = false;

  const render = async (keepLabelPrefix?: string): Promise<void> => {
    qp.items = await build();
    const again = keepLabelPrefix && qp.items.find(i => i.label.includes(keepLabelPrefix));
    if (again) qp.activeItems = [again];
  };

  return new Promise<void>(resolve => {
    qp.onDidAccept(async () => {
      const item = qp.selectedItems[0] ?? qp.activeItems[0];
      if (!item || busy) return;
      if (item.toggle) {
        busy = true;
        qp.busy = true;
        try {
          await item.toggle();
          await render(item.label.replace(/^\$\([\w-]+\)\s*/, '').split(':')[0]);
        } finally {
          busy = false;
          qp.busy = false;
        }
      } else if (item.open) {
        pending = item;
        qp.hide();
      }
    });
    qp.onDidHide(async () => {
      qp.dispose();
      const item = pending;
      if (item?.open) {
        await item.open();
        if (!item.close) await showMenu(title, build);
      }
      resolve();
    });
    void render().then(() => qp.show());
  });
}

async function pickMode(): Promise<void> {
  const s = settings();
  const modes: EnhancerMode[] = ['Select', 'Hybrid', 'Fallback'];
  const picked = await vscode.window.showQuickPick(
    modes.map(mode => ({ label: mode, description: mode === s.enhancerMode ? 'current' : undefined, detail: modeSummary(mode, s.provider), mode })),
    { title: 'Workflow Enhancer: Enhancer Mode', placeHolder: `Current: ${s.enhancerMode}` },
  );
  if (picked && picked.mode !== s.enhancerMode) await setMode(picked.mode);
}

async function pickProvider(): Promise<void> {
  const { provider: current, enhancerMode } = settings();
  const items = await Promise.all(PROVIDERS.map(async p => ({
    label: PROVIDER_LABELS[p],
    description: p === current ? 'current' : undefined,
    detail: await keyState(p),
    provider: p,
  })));
  const picked = await vscode.window.showQuickPick(items, { title: `Workflow Enhancer: ${providerRole(enhancerMode)}`, placeHolder: `Current: ${PROVIDER_LABELS[current]}` });
  if (picked && picked.provider !== current) await setProvider(picked.provider);
}

async function providerItems(s: Settings): Promise<MenuItem[]> {
  if (s.enhancerMode !== 'Fallback') {
    return [{ label: `$(server) ${providerRole(s.enhancerMode)}: ${PROVIDER_LABELS[s.provider]}`, description: await keyState(s.provider), open: pickProvider }];
  }
  const { current, limited, usage } = await fallbackStatus(s);
  const waiting = [
    ...(limited.length ? [`limit reached: ${limited.map(p => PROVIDER_LABELS[p]).join(', ')}`] : []),
    ...usage,
  ].map(t => ` · ${t}`).join('');
  return [{
    label: `$(list-ordered) Order: ${chainText}`,
    description: current ? `now: ${PROVIDER_LABELS[current]}${waiting}` : '$(warning) no provider ready · set an API key',
  }];
}

async function enhancerItems(): Promise<MenuItem[]> {
  const s = settings();
  return [
    separator('Workflow Enhancer'),
    {
      label: `${stateIcon(s.enableEnhancer)} Status: ${s.enableEnhancer ? 'Enabled' : 'Disabled'}`,
      description: s.enableEnhancer ? 'pick to disable' : 'pick to enable',
      toggle: () => updateSetting('enableEnhancer', !s.enableEnhancer),
    },
    { label: `$(settings) Enhancer Mode: ${s.enhancerMode}`, description: 'pick to change', open: pickMode },
    ...(await providerItems(s)),
    { label: `$(sparkle) Inline suggestions: ${PROVIDER_LABELS[inlineProvider(s)]}`, description: 'set by Enhancer Mode' },
    separator('Context'),
    (() => {
      const access = effectiveFolder();
      if (!access) return { label: '$(folder) Folder access: not allowed', description: 'only the current file is changed · pick to allow', open: () => folderAccessCommand() };
      return {
        label: `$(folder-opened) Folder access: ${folderName(access.folder)}`,
        description: access.automatic ? 'the project folder, used without asking · pick to change' : 'read & write until VS Code is closed · pick to change',
        open: () => folderAccessCommand(),
      };
    })(),
    {
      label: `$(attach) Attachments: ${attachments().length || 'none'}`,
      description: attachments().length ? attachments().map(attachmentName).join(', ') : 'pick to attach PDF, TXT and other files',
      open: manageAttachments,
    },
    separator('Settings'),
    { label: '$(key) Set API Key…', open: () => vscode.commands.executeCommand('workflowOptimizer.setApiKey'), close: true },
    ...(reportsEnabled()
      ? [{ label: '$(report) Send Error Report…', description: 'to the author, after you see it', open: () => vscode.commands.executeCommand('workflowOptimizer.sendErrorReport'), close: true }]
      : []),
  ];
}

async function promptDelay(): Promise<void> {
  const current = settings().inlineDelayMs;
  const input = await vscode.window.showInputBox({
    title: 'Inline Helper: Trigger delay (ms)',
    prompt: 'How long to wait after typing stops before an automatic suggestion is requested.',
    value: String(current),
    validateInput: v => (/^\s*\d{1,5}\s*$/.test(v) ? undefined : 'Enter a whole number of milliseconds (0–99999).'),
  });
  if (input !== undefined && Number(input) !== current) await updateSetting('inlineDelayMs', Number(input));
}

async function inlineItems(): Promise<MenuItem[]> {
  const s = settings();
  const auto = s.inlineTriggerMode === 'AUTO';
  return [
    separator('Inline Helper'),
    {
      label: `${stateIcon(s.enableInlineHelper)} Enable inline helper: ${onOff(s.enableInlineHelper)}`,
      description: s.enableInlineHelper ? 'pick to turn off' : 'pick to turn on',
      toggle: () => updateSetting('enableInlineHelper', !s.enableInlineHelper),
    },
    {
      label: `$(zap) Trigger inline helper: ${s.inlineTriggerMode}`,
      description: auto ? 'suggests while typing · pick for MANUAL' : 'only on request · pick for AUTO',
      toggle: () => updateSetting('inlineTriggerMode', auto ? 'MANUAL' : 'AUTO'),
    },
    {
      label: `$(clock) Trigger delay (ms): ${s.inlineDelayMs}`,
      description: auto ? 'pick to change' : 'used in AUTO mode only',
      open: promptDelay,
    },
  ];
}

function disabledWarning(): boolean {
  if (isExamActive()) {
    void vscode.window.showWarningMessage(EXAM_AI_OFF);
    return true;
  }
  if (isEnabled()) return false;
  void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
  return true;
}

export const enhancerMenuCommand = (): Promise<void> | undefined =>
  disabledWarning() ? undefined : showMenu('Workflow Enhancer', enhancerItems);

export const inlineHelperMenuCommand = (): Promise<void> | undefined =>
  disabledWarning() ? undefined : showMenu('Inline Helper', inlineItems);

/** Two status bar icons that open the menus above; hidden while the extension is disabled. */
export class StatusBar implements vscode.Disposable {
  private readonly enhancer = vscode.window.createStatusBarItem('workflowOptimizer.enhancer', vscode.StatusBarAlignment.Right, 100);
  private readonly inline = vscode.window.createStatusBarItem('workflowOptimizer.inlineHelper', vscode.StatusBarAlignment.Right, 99.9);
  private readonly subscriptions: vscode.Disposable[];

  constructor() {
    this.enhancer.name = 'Workflow Enhancer';
    this.enhancer.text = '$(remote-explorer)';
    this.enhancer.command = 'workflowOptimizer.enhancerMenu';
    this.inline.name = 'Inline Helper';
    this.inline.text = '$(code)';
    this.inline.command = 'workflowOptimizer.inlineHelperMenu';
    this.subscriptions = [
      this.enhancer,
      this.inline,
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('workflowOptimizer')) this.refresh();
      }),
      onDidChangeFolderAccess(() => this.refresh()),
      // The tooltip names the project folder of the active file.
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
      onDidChangeAttachments(() => this.refresh()),
      onDidChangeExam(() => this.refresh()),
    ];
    this.refresh();
  }

  refresh(): void {
    const s = settings();
    if (!s.enable) {
      this.enhancer.hide();
      this.inline.hide();
      return;
    }
    this.enhancer.tooltip = `Workflow Enhancer: ${s.enableEnhancer ? 'Enabled' : 'Disabled'}\nMode: ${s.enhancerMode} · ${modeSummary(s.enhancerMode, s.provider)}` +
      `\nFolder: ${effectiveFolder() ? `${folderName(effectiveFolder()!.folder)} (read & write)` : 'not allowed'}${attachments().length ? ` · ${attachments().length} attached` : ''}`;
    this.enhancer.color = s.enableEnhancer ? undefined : DIMMED;
    this.inline.tooltip = `Inline helper: ${onOff(s.enableInlineHelper)} · ${PROVIDER_LABELS[inlineProvider(s)]}\nTrigger: ${s.inlineTriggerMode} · ${s.inlineDelayMs} ms`;
    this.inline.color = s.enableInlineHelper ? undefined : DIMMED;
    // During exam practice both are locked, in warning colours so it shows on this side of the status bar too.
    const exam = isExamActive();
    const locked = exam ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    this.enhancer.text = exam ? '$(lock) $(remote-explorer)' : '$(remote-explorer)';
    this.inline.text = exam ? '$(lock) $(code)' : '$(code)';
    this.enhancer.backgroundColor = locked;
    this.inline.backgroundColor = locked;
    if (exam) {
      this.enhancer.tooltip = `Workflow Enhancer: off during exam practice`;
      this.inline.tooltip = `Inline helper: off during exam practice`;
    }
    this.enhancer.show();
    this.inline.show();
  }

  dispose(): void {
    for (const d of this.subscriptions) d.dispose();
  }
}

