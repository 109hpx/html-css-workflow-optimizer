// Runs test/e2e/suite.js inside a real, installed VS Code with a throwaway profile and workspace.
// Usage: npm run test:e2e   (set VSCODE_EXE to use another VS Code build, WFO_E2E_EXTENSION to test an unpacked
// .vsix or an installed copy instead of this checkout)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(process.env.WFO_E2E_EXTENSION || path.join(__dirname, '..', '..'));
const exe = process.env.VSCODE_EXE
  || (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe')
    : process.platform === 'darwin'
      ? '/Applications/Visual Studio Code.app/Contents/MacOS/Electron'
      : '/usr/share/code/code');
if (!fs.existsSync(exe)) {
  console.error(`VS Code not found at ${exe}. Set VSCODE_EXE to its executable.`);
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wfo-e2e-'));
const workspace = path.join(tmp, 'workspace');
const userData = path.join(tmp, 'user-data');
const results = path.join(tmp, 'results.txt');
fs.mkdirSync(workspace);
fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
  'workbench.startupEditor': 'none',
  'security.workspace.trust.enabled': false,
  'update.mode': 'none',
  'telemetry.telemetryLevel': 'off',
  'git.enabled': false,
  'files.eol': '\n',
  // A new profile opens the chat view, whose input can take the focus away from the editor being typed into.
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'chat.disableAIFeatures': true,
  // Without PHP installed, VS Code's own PHP validation would show "PHP installation could not be found" errors.
  'php.validate.enable': false,
  // Most tests grant folder access themselves; "Project folder" is tested on its own.
  'workflowOptimizer.folderAccess': 'Ask',
  // 0.5.0 settings: the suite checks that activation moves them to the 0.6.0 ones. The key is a dummy.
  'workflowOptimizer.inlineProvider': 'groq',
  'workflowOptimizer.endpoint': 'http://localhost:1234/v1/chat/completions',
  'workflowOptimizer.apiKey': 'gsk_e2e_dummy_not_a_real_key',
}, null, 2));

const env = { ...process.env, WFO_E2E_RESULTS: results, WFO_E2E_LOGS: path.join(userData, 'logs') };
delete env.ELECTRON_RUN_AS_NODE;
const args = [
  workspace,
  `--extensionDevelopmentPath=${root}`,
  `--extensionTestsPath=${path.join(__dirname, 'suite.js')}`,
  `--user-data-dir=${userData}`,
  `--extensions-dir=${path.join(tmp, 'extensions')}`,
  '--disable-extensions',
  '--disable-workspace-trust',
  '--skip-welcome',
  '--skip-release-notes',
  '--new-window',
];

console.log(`Starting ${exe}\nExtension: ${root}`);
const child = spawn(exe, args, { env, stdio: 'ignore' });
child.on('exit', code => {
  const text = fs.existsSync(results) ? fs.readFileSync(results, 'utf8') : 'No results were written (VS Code did not run the suite).\n';
  process.stdout.write(text);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  process.exit(code ?? 1);
});
