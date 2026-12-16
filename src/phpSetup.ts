import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { isEnabled } from './config';
import { logFailure } from './errorReport';

/** Where PHP is usually installed when it is not on PATH (XAMPP does not add itself to PATH). */
export const PHP_LOCATIONS = process.platform === 'win32'
  ? ['C:\\xampp\\php\\php.exe', 'D:\\xampp\\php\\php.exe', 'C:\\php\\php.exe', path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PHP', 'php.exe')]
  : ['/Applications/XAMPP/xamppfiles/bin/php', '/opt/lampp/bin/php'];

const PHP_EXE = process.platform === 'win32' ? 'php.exe' : 'php';

export function onPath(exe: string, pathVar = process.env.PATH ?? ''): boolean {
  return pathVar.split(path.delimiter).filter(Boolean).some(dir => fs.existsSync(path.join(dir, exe)));
}

export const findPhp = (locations: readonly string[] = PHP_LOCATIONS): string | undefined => locations.find(p => fs.existsSync(p));

/**
 * VS Code checks PHP files with a PHP executable it looks for on PATH only, and reports
 * "Cannot validate since a PHP installation could not be found" otherwise. When PHP is installed
 * elsewhere (XAMPP), offer once per session to point php.validate.executablePath at it.
 */
export class PhpSetup implements vscode.Disposable {
  private asked = false;
  private readonly subscription = vscode.window.onDidChangeActiveTextEditor(e => this.check(e?.document));

  constructor(private readonly log: vscode.LogOutputChannel) {
    this.check(vscode.window.activeTextEditor?.document);
  }

  dispose(): void {
    this.subscription.dispose();
  }

  private check(doc: vscode.TextDocument | undefined): void {
    if (this.asked || !doc || doc.languageId !== 'php' || !isEnabled(doc)) return;
    const validate = vscode.workspace.getConfiguration('php.validate', doc.uri);
    if (validate.get<boolean>('enable') === false || validate.get<string>('executablePath')?.trim()) return;
    if (onPath(PHP_EXE)) return;
    const found = findPhp();
    if (!found) return;
    this.asked = true;
    void vscode.window
      .showInformationMessage(`PHP is installed at ${found}, but VS Code does not use it, so PHP files are not checked for errors. Use it?`, 'Use It')
      .then(async choice => {
        if (choice !== 'Use It') return;
        await vscode.workspace.getConfiguration('php.validate').update('executablePath', found, vscode.ConfigurationTarget.Global);
        void vscode.window.showInformationMessage(`PHP files are now checked with ${found}.`);
      })
      .then(undefined, err => logFailure(this.log, 'PHP setup', err));
  }
}
