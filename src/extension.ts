import * as vscode from 'vscode';
import { enhanceSelectionCommand } from './ai/refactor';
import { InlineHelper } from './ai/inline';
import { selectModelCommand } from './ai/modelPicker';
import { initCredentials, offerLegacyMigration } from './ai/credentials';
import { clearApiKeyCommand, setApiKeyCommand } from './ai/keyCommands';
import { errorMessage, isEnabled, isHtml, migrateProviderSetting } from './config';
import { showShortcutsCommand } from './help';
import { StatusBar, enhancerMenuCommand, inlineHelperMenuCommand } from './statusBar';
import { CssCompletionProvider, HtmlCompletionProvider, TemplateOnEnter } from './html/completion';
import { TagEditor } from './html/tagEditing';
import { CssSync } from './sync/cssSync';
import { computeScaffoldEdits, generateDomHandlersCommand } from './sync/domScaffold';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('HTML & CSS Workflow Optimizer', { log: true });
  const cssSync = new CssSync(log);

  context.subscriptions.push(
    initCredentials(context),
    log,
    cssSync,
    new TagEditor(),
    new TemplateOnEnter(),
    new StatusBar(),
    vscode.languages.registerCompletionItemProvider({ language: 'html' }, new HtmlCompletionProvider(), '@', '<'),
    vscode.languages.registerCompletionItemProvider({ language: 'css' }, new CssCompletionProvider(), '#'),
    vscode.languages.registerInlineCompletionItemProvider(
      [{ language: 'html' }, { language: 'css' }, { language: 'javascript' }],
      new InlineHelper(),
    ),
    // DOM scaffolding is folded into the save itself, so the saved file never ends up dirty again.
    vscode.workspace.onWillSaveTextDocument(e => {
      if (e.document.languageId !== 'html' || !isEnabled(e.document)) return;
      try {
        const edits = computeScaffoldEdits(e.document);
        if (edits.length) e.waitUntil(Promise.resolve(edits));
      } catch (err) {
        log.error(`DOM scaffolding failed: ${errorMessage(err)}`);
      }
    }),
    vscode.commands.registerCommand('workflowOptimizer.enhanceSelection', enhanceSelectionCommand),
    vscode.commands.registerCommand('workflowOptimizer.showShortcuts', () => showShortcutsCommand(context)),
    vscode.commands.registerCommand('workflowOptimizer.enhancerMenu', enhancerMenuCommand),
    vscode.commands.registerCommand('workflowOptimizer.inlineHelperMenu', inlineHelperMenuCommand),
    vscode.commands.registerCommand('workflowOptimizer.selectModel', selectModelCommand),
    vscode.commands.registerCommand('workflowOptimizer.setApiKey', setApiKeyCommand),
    vscode.commands.registerCommand('workflowOptimizer.clearApiKey', clearApiKeyCommand),
    vscode.commands.registerCommand('workflowOptimizer.generateDomHandlers', generateDomHandlersCommand),
    vscode.commands.registerCommand('workflowOptimizer.syncCss', async () => {
      const doc = vscode.window.activeTextEditor?.document;
      if (!doc || !isHtml(doc)) {
        void vscode.window.showInformationMessage('Open a saved HTML file to sync its selectors to CSS.');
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

  void migrateProviderSetting().catch(err => log.error(`Provider setting migration failed: ${errorMessage(err)}`));
  if (isEnabled()) {
    void offerLegacyMigration().catch(err => log.error(`API key migration failed: ${errorMessage(err)}`));
  }
}

export function deactivate(): void {}
