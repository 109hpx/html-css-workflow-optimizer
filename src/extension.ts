import * as vscode from 'vscode';
import { enhanceSelectionCommand } from './ai/refactor';
import { InlineHelper } from './ai/inline';
import { selectModelCommand } from './ai/modelPicker';
import { attachFilesCommand, detach, disposeAttachments } from './ai/attachments';
import { KeyFieldSync, initCredentials } from './ai/credentials';
import { registerProposalProvider } from './ai/fileChanges';
import { disposeFolderAccess, folderAccessCommand, revokeFolder } from './ai/folderAccess';
import { clearApiKeyCommand, setApiKeyCommand, verifyKey } from './ai/keyCommands';
import { isEnabled, isMarkupLanguage, isPageFile } from './config';
import { PageCheck } from './check/pageCheck';
import { ExamMode } from './exam/examMode';
import { generateHtmlCommand, generateListCommand, generatePageLayoutCommand, generateTableCommand } from './html/generators';
import { JsCompletionProvider } from './js/jsCompletions';
import { SqlCompletionProvider } from './sql/sqlCompletions';
import { StatementTemplates } from './js/statementTemplates';
import { PhpSetup } from './phpSetup';
import { migrateSettings } from './migrate';
import { showShortcutsCommand } from './help';
import { initErrorReports, logFailure } from './errorReport';
import { StatusBar, enhancerMenuCommand, inlineHelperMenuCommand } from './statusBar';
import { CssCompletionProvider, HtmlCompletionProvider, TemplateOnEnter } from './html/completion';
import { TagEditor } from './html/tagEditing';
import { CssSync } from './sync/cssSync';
import { computeScaffoldEdits, generateDomHandlersCommand } from './sync/domScaffold';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('HTML & CSS Workflow Optimizer', { log: true });
  const sqlCompletions = new SqlCompletionProvider();
  const cssSync = new CssSync(log);

  context.subscriptions.push(
    initCredentials(context),
    log,
    initErrorReports(context),
    new ExamMode(context.globalState),
    cssSync,
    new TagEditor(),
    new TemplateOnEnter(),
    new StatementTemplates(),
    new PageCheck(),
    new StatusBar(),
    new PhpSetup(log),
    new KeyFieldSync(verifyKey, log),
    disposeFolderAccess(),
    registerProposalProvider(),
    disposeAttachments(),
    vscode.languages.registerCompletionItemProvider([{ language: 'html' }, { language: 'php' }], new HtmlCompletionProvider(), '@', '<'),
    vscode.languages.registerCompletionItemProvider({ language: 'css' }, new CssCompletionProvider(), '#'),
    vscode.languages.registerCompletionItemProvider(
      [{ language: 'javascript' }, { language: 'html' }, { language: 'php' }],
      new JsCompletionProvider(),
      "'", '"', '`', '#', '.',
    ),
    sqlCompletions,
    vscode.languages.registerCompletionItemProvider([{ language: 'sql' }, { language: 'php' }], sqlCompletions, '.', ' '),
    vscode.languages.registerInlineCompletionItemProvider(
      [{ language: 'html' }, { language: 'php' }, { language: 'css' }, { language: 'javascript' }],
      new InlineHelper(),
    ),
    // DOM scaffolding is folded into the save itself, so the saved file never ends up dirty again.
    vscode.workspace.onWillSaveTextDocument(e => {
      if (!isMarkupLanguage(e.document.languageId) || !isEnabled(e.document)) return;
      try {
        const edits = computeScaffoldEdits(e.document);
        if (edits.length) e.waitUntil(Promise.resolve(edits));
      } catch (err) {
        logFailure(log, 'DOM scaffolding', err);
      }
    }),
    vscode.commands.registerCommand('workflowOptimizer.enhanceSelection', enhanceSelectionCommand),
    vscode.commands.registerCommand('workflowOptimizer.attachFiles', attachFilesCommand),
    vscode.commands.registerCommand('workflowOptimizer.folderAccess', () => folderAccessCommand()),
    vscode.commands.registerCommand('workflowOptimizer.allowFolderAccess', (target?: unknown) => folderAccessCommand(target)),
    vscode.commands.registerCommand('workflowOptimizer.revokeFolderAccess', revokeFolder),
    vscode.commands.registerCommand('workflowOptimizer.clearAttachments', () => detach()),
    vscode.commands.registerCommand('workflowOptimizer.showShortcuts', () => showShortcutsCommand(context)),
    vscode.commands.registerCommand('workflowOptimizer.enhancerMenu', enhancerMenuCommand),
    vscode.commands.registerCommand('workflowOptimizer.inlineHelperMenu', inlineHelperMenuCommand),
    vscode.commands.registerCommand('workflowOptimizer.selectModel', selectModelCommand),
    vscode.commands.registerCommand('workflowOptimizer.setApiKey', setApiKeyCommand),
    vscode.commands.registerCommand('workflowOptimizer.clearApiKey', clearApiKeyCommand),
    vscode.commands.registerCommand('workflowOptimizer.generateDomHandlers', generateDomHandlersCommand),
    vscode.commands.registerCommand('workflowOptimizer.generateHtml', () => generateHtmlCommand()),
    vscode.commands.registerCommand('workflowOptimizer.generateTable', generateTableCommand),
    vscode.commands.registerCommand('workflowOptimizer.generateList', generateListCommand),
    vscode.commands.registerCommand('workflowOptimizer.generatePageLayout', generatePageLayoutCommand),
    vscode.commands.registerCommand('workflowOptimizer.syncCss', async () => {
      const doc = vscode.window.activeTextEditor?.document;
      if (!doc || !isPageFile(doc)) {
        void vscode.window.showInformationMessage('Open a saved HTML or PHP file to sync its selectors to CSS.');
        return;
      }
      if (!isEnabled(doc)) {
        void vscode.window.showWarningMessage('HTML & CSS Workflow Optimizer is disabled (workflowOptimizer.enable).');
        return;
      }
      await cssSync.run(doc, true);
    }),
    vscode.commands.registerCommand('workflowOptimizer.triggerInlineHelper', () =>
      vscode.commands.executeCommand('editor.action.inlineSuggest.trigger'),
    ),
  );

  void migrateSettings().catch(err => logFailure(log, 'Settings migration', err));
}

export function deactivate(): void {}
