// End-to-end checks that run inside a real VS Code window (see run.js). Every feature is driven the way a user
// would: typing, suggestions, saving, status bar menus and notification buttons. Providers are faked by a local server.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vscode = require('vscode');

const RESULTS = process.env.WFO_E2E_RESULTS;
const Global = vscode.ConfigurationTarget.Global;
const say = line => {
  console.log(line);
  if (RESULTS) fs.appendFileSync(RESULTS, `${line}\n`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(check, what, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

let ws;
const cfg = () => vscode.workspace.getConfiguration('workflowOptimizer');
const set = (key, value) => cfg().update(key, value, Global);
const typeText = text => vscode.commands.executeCommand('type', { text });
async function typeChars(text) {
  for (const ch of text) {
    await typeText(ch);
    await sleep(30);
  }
}
async function open(name, content) {
  const file = path.join(ws, name);
  fs.writeFileSync(file, content);
  const doc = await vscode.workspace.openTextDocument(file);
  const ed = await vscode.window.showTextDocument(doc);
  await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  return ed;
}
const place = (ed, line, ch) => { ed.selection = new vscode.Selection(line, ch, line, ch); };
const read = name => fs.readFileSync(path.join(ws, name), 'utf8');
const acceptPrimary = () => vscode.commands.executeCommand('notification.acceptPrimaryAction');

// Fake OpenAI-compatible provider. A reply is the answer text, { status, body } for a JSON answer, or
// { stream: [pieces], delayMs } for an answer streamed as server-sent events.
const replies = [];
const requests = [];
let streamsDone = 0;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', async () => {
    requests.push(body ? JSON.parse(body) : {});
    const r = replies.shift() ?? '';
    if (r.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const piece of r.stream) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
        await sleep(r.delayMs);
      }
      res.end('data: [DONE]\n\n');
      streamsDone++;
      return;
    }
    res.writeHead(typeof r === 'object' ? r.status : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(typeof r === 'object' ? r.body : { choices: [{ message: { content: r } }] }));
  });
});

// Fake CLD (Messages API). The extension's SDK client finds it through ANTHROPIC_BASE_URL, set in run().
// A reply is { status, body } for a JSON answer, or { text: [pieces] } for an answer streamed as SSE events.
const claudeReplies = [];
const claudeRequests = [];
const claudeServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    claudeRequests.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : undefined });
    const r = claudeReplies.shift() ?? { status: 500, body: { type: 'error', error: { type: 'api_error', message: 'no reply queued' } } };
    if (!r.text) {
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r.body));
      return;
    }
    const model = req.headers['content-type'] && body ? JSON.parse(body).model : 'claude-opus-5-5';
    const events = [
      ['message_start', { type: 'message_start', message: { id: 'msg_e2e', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['ping', { type: 'ping' }],
      ...r.text.map(text => ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }]),
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''));
  });
});
const CLAUDE_KEY = `sk-ant-api03-e2e-${'k'.repeat(40)}`;
const claudeModels = ids => ({ status: 200, body: { data: ids.map(id => ({ id, type: 'model', display_name: id, created_at: '2026-01-01T00:00:00Z' })), has_more: false, first_id: ids[0], last_id: ids[ids.length - 1] } });
async function afterClaudeRequest(n) {
  await waitFor(() => claudeRequests.length >= n, `CLD request ${n}`);
  await sleep(500);
}

/**
 * Writes a workspace file and waits until VS Code shows the new content in any open document of it:
 * otherwise CSS sync can read the old content and its save then conflicts with the file on disk.
 */
async function writeSynced(rel, content) {
  const file = path.join(ws, rel);
  fs.writeFileSync(file, content);
  const open = vscode.workspace.textDocuments.find(d => d.uri.fsPath.toLowerCase() === file.toLowerCase());
  if (open) await waitFor(() => open.getText() === content, `${rel} reloaded`, 4000);
}

/** The last lines of this extension's log, to explain a failure. */
function extensionLogTail(lines = 12) {
  const found = [];
  const walk = dir => {
    for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('Workflow Optimizer.log')) found.push(p);
    }
  };
  walk(process.env.WFO_E2E_LOGS || '');
  return found.map(f => fs.readFileSync(f, 'utf8').trim().split('\n').slice(-lines).join('\n')).filter(Boolean).join('\n');
}

const tests = [];
// WFO_E2E_ONLY=<part of a test name> runs only the matching tests.
const test = (name, fn) => (!process.env.WFO_E2E_ONLY || name.includes(process.env.WFO_E2E_ONLY)) && tests.push([name, fn]);
let migration;

test('settings: 0.5.0 provider, endpoint and plain-text key were moved on startup', async () => {
  assert.deepStrictEqual(migration, {
    provider: 'GQ',
    localEndpoint: 'http://localhost:1234/v1/chat/completions',
    gqKeyField: '•••• saved (encrypted)',
    inlineProvider: undefined,
    endpoint: undefined,
    apiKey: undefined,
  });
});

test('settings: new defaults (Enhancer off, Hybrid, Automatic, COP, threshold 75)', async () => {
  const d = key => cfg().inspect(key)?.defaultValue;
  assert.deepStrictEqual(
    ['enable', 'enableEnhancer', 'enhancerMode', 'enhancerApply', 'fallbackThreshold', 'selected/PreferredProvider', 'enableInlineHelper', 'inlineTriggerMode', 'inlineDelayMs'].map(d),
    [true, false, 'Hybrid', 'Automatic', 75, 'COP', true, 'AUTO', 700],
  );
});

test('settings: a key pasted into "LOCAL API Key" moves to encrypted storage and is verified', async () => {
  await vscode.commands.executeCommand('notifications.clearAll');
  replies.push({ status: 200, body: { data: [{ id: 'm1' }, { id: 'm2' }] } });
  requests.length = 0;
  await set('LOCAL API Key', 'local-e2e-key');
  await waitFor(() => cfg().inspect('LOCAL API Key')?.globalValue === '•••• saved (encrypted)', 'marker in the field', 6000);
  await afterRequest(1); // the verification lists the LOCAL models with the stored key
  await set('LOCAL API Key', undefined);
  await sleep(800); // the "removed" notification
  assert.strictEqual(cfg().inspect('LOCAL API Key')?.globalValue, undefined);
});

// ---------- Templates and snippets ----------

/**
 * Accepts the suggestion list once it shows. On a busy machine VS Code may not open it by itself after a
 * trigger character, so after 2 s it is opened explicitly (the provider is the same either way).
 */
async function acceptSuggestionAfter(type) {
  await type();
  const doc = vscode.window.activeTextEditor.document;
  const typed = doc.version;
  const start = Date.now();
  let invoked = false;
  await sleep(400);
  while (doc.version === typed && Date.now() - start < 8000) {
    if (!invoked && Date.now() - start > 2000) {
      invoked = true;
      await vscode.commands.executeCommand('editor.action.triggerSuggest');
    }
    await vscode.commands.executeCommand('acceptSelectedSuggestion');
    await sleep(300);
  }
}

test('CSS template provider offers "CSS base template" for "#" on an empty line', async () => {
  const ed = await open('tpl-provider.css', '');
  await ed.edit(b => b.insert(new vscode.Position(0, 0), '#'));
  const list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', ed.document.uri, new vscode.Position(0, 1), '#');
  const labels = list.items.map(i => (typeof i.label === 'string' ? i.label : i.label.label));
  assert.ok(labels.includes('CSS base template'), `items: ${labels.slice(0, 15).join(', ')}`);
});

test('CSS template: typing "#" + Enter in an empty file inserts it', async () => {
  const ed = await open('tpl-empty.css', '');
  await acceptSuggestionAfter(() => typeText('#'));
  await waitFor(() => ed.document.getText().includes('font-family'), 'CSS template text', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
  assert.ok(ed.document.getText().startsWith('body{'), JSON.stringify(ed.document.getText().slice(0, 40)));
});

test('CSS template: typing "#" + Enter below existing rules inserts it', async () => {
  const ed = await open('tpl-rules.css', '.a{\n    color: red;\n}\n\n');
  place(ed, 4, 0);
  await acceptSuggestionAfter(() => typeText('#'));
  await waitFor(() => ed.document.getText().includes('font-family'), 'CSS template text', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
  assert.ok(ed.document.getText().startsWith('.a{\n    color: red;\n}\n\nbody{'));
});

test('CSS template: "#" + Enter pressed before the suggestion list appears still inserts it', async () => {
  const ed = await open('tpl-fast.css', '.a{}\n\n');
  place(ed, 2, 0);
  await typeText('#');
  await typeText('\n');
  await waitFor(() => ed.document.getText().startsWith('.a{}\n\nbody{\n    font-family'), 'CSS template text', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText().slice(0, 60))}`); });
});

test('CSS template inside an HTML <style> block: "#" + Enter inserts it indented', async () => {
  const ed = await open('tpl-style.html', '<style>\n    \n</style>\n');
  place(ed, 1, 4);
  await typeText('#');
  await typeText('\n');
  await waitFor(() => ed.document.getText().startsWith('<style>\n    body{\n        font-family'), 'indented CSS template', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText().slice(0, 80))}`); });
});

test('HTML template: "@" + Enter pressed before the suggestion list appears still inserts it', async () => {
  const ed = await open('tpl-fast.html', '');
  await typeText('@');
  await typeText('\n');
  await waitFor(() => ed.document.getText().startsWith('<!DOCTYPE html>'), 'HTML template', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText().slice(0, 80))}`); });
});

test('HTML template: typing "@" + Enter inserts the page skeleton', async () => {
  const ed = await open('tpl.html', '');
  await acceptSuggestionAfter(() => typeText('@'));
  await waitFor(() => ed.document.getText().startsWith('<!DOCTYPE html>'), 'HTML template', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText().slice(0, 80))}`); });
});

test('tag snippet: "div" + Enter inserts <div id="" class=""></div>', async () => {
  const ed = await open('snip.html', '');
  await typeText('div');
  await acceptSuggestionAfter(() => vscode.commands.executeCommand('editor.action.triggerSuggest'));
  await waitFor(() => ed.document.getText().startsWith('<div id="'), 'div snippet', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
  assert.strictEqual(ed.document.getText(), '<div id="" class=""></div>');
});

// ---------- Smart tagging ----------

test('auto-close: typing <section> adds </section>', async () => {
  const ed = await open('close.html', '');
  await typeChars('<section>');
  await waitFor(() => ed.document.getText() === '<section></section>', 'closing tag', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
});

test('wrap: typing <b> before text wraps the text', async () => {
  const ed = await open('wrap.html', 'Hello world');
  place(ed, 0, 0);
  await typeChars('<b>');
  await waitFor(() => ed.document.getText() === '<b>Hello world</b>', 'wrapped text', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
});

test('rename: typing a new name slowly over the selected tag name renames the closing tag', async () => {
  const ed = await open('rename-slow.html', '<ul>\n  <li>a</li>\n</ul>');
  ed.selection = new vscode.Selection(0, 1, 0, 3);
  await typeChars('ol');
  await waitFor(() => ed.document.getText() === '<ol>\n  <li>a</li>\n</ol>', 'renamed closing tag', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
});

test('rename: deleting the name and typing a new one keeps the pair linked', async () => {
  const ed = await open('rename-empty.html', '<p>x</p>');
  ed.selection = new vscode.Selection(0, 1, 0, 2);
  await vscode.commands.executeCommand('deleteLeft');
  await waitFor(() => ed.document.getText() === '<>x</>', 'emptied pair', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
  await typeChars('h2');
  await waitFor(() => ed.document.getText() === '<h2>x</h2>', 'refilled pair', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
});

test('rename: typing a new name fast (all keys at once) still renames the closing tag', async () => {
  const ed = await open('rename.html', '<div>x</div>');
  ed.selection = new vscode.Selection(0, 1, 0, 4);
  await typeText('span');
  await waitFor(() => ed.document.getText() === '<span>x</span>', 'renamed closing tag', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
});

// ---------- JavaScript templates ----------

const nextField = () => vscode.commands.executeCommand('jumpToNextSnippetPlaceholder');
const expectText = (ed, text, what) => waitFor(() => ed.document.getText() === text, what, 8000)
  .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });

test('JS: "if(" inserts the if template; Tab goes left side, right side, body', async () => {
  const ed = await open('t-if.js', '');
  await typeChars('if(');
  await expectText(ed, 'if( == ){\n    \n}', 'if template');
  await typeChars('a');
  await nextField();
  await typeChars('5');
  await nextField();
  await typeChars('x = 1;');
  await expectText(ed, 'if(a == 5){\n    x = 1;\n}', 'filled if');
});

test('JS: "for(" inserts the counting loop; the limit comes first, then the body', async () => {
  const ed = await open('t-for.js', '');
  await typeChars('for(');
  await expectText(ed, 'for (let i = 0; i < ; i++) {\n    \n}', 'for template');
  await typeChars('10');
  await nextField();
  await typeChars('sum += i;');
  await expectText(ed, 'for (let i = 0; i < 10; i++) {\n    sum += i;\n}', 'filled for');
});

test('JS: "while(" and "do while" insert their loops with the cursor in the body', async () => {
  const ed = await open('t-while.js', '');
  await typeChars('while(');
  await expectText(ed, 'while (i < 10) {\n    \n    i++;\n}', 'while template');
  await typeChars('x = i;');
  await expectText(ed, 'while (i < 10) {\n    x = i;\n    i++;\n}', 'filled while');
  const dw = await open('t-dowhile.js', '');
  await typeChars('do while');
  await expectText(dw, 'do {\n    \n    i++;\n}\nwhile (i < 10);', 'do…while template');
  await typeChars('x = i;');
  await expectText(dw, 'do {\n    x = i;\n    i++;\n}\nwhile (i < 10);', 'filled do…while');
});

test('JS in an HTML <script>: "else if(" keeps "} else" and the indentation; not outside <script>', async () => {
  const ed = await open('t-script.html', '<script>\n    if (a) {\n        b();\n    } \n</script>\n<p>\n\n</p>\n');
  place(ed, 3, 6);
  await typeChars('else if(');
  await expectText(ed, '<script>\n    if (a) {\n        b();\n    } else if( == ){\n        \n    }\n</script>\n<p>\n\n</p>\n', 'else if template');
  place(ed, 8, 0);
  await typeChars('if(');
  await sleep(600);
  assert.ok(!ed.document.lineAt(8).text.includes('=='), JSON.stringify(ed.document.lineAt(8).text));
});

test('JS: no template after code, in a comment, or for the "while(" ending a do { } block', async () => {
  const after = await open('t-after.js', 'let ok = \n');
  place(after, 0, 9);
  await typeChars('if(');
  const comment = await open('t-comment.js', '// \n');
  place(comment, 0, 3);
  await typeChars('for(');
  const tail = await open('t-tail.js', 'do {\n    x();\n}\n\n');
  place(tail, 3, 0);
  await typeChars('while(');
  await sleep(800);
  assert.ok(!after.document.getText().includes('=='), JSON.stringify(after.document.getText()));
  assert.ok(!comment.document.getText().includes('let i'), JSON.stringify(comment.document.getText()));
  assert.ok(!tail.document.getText().includes('i++'), JSON.stringify(tail.document.getText()));
});

// ---------- PHP pages ----------

test('PHP: "@" + Enter inserts the page template in the HTML part, not inside <?php ?>', async () => {
  const ed = await open('tpl.php', '');
  assert.strictEqual(ed.document.languageId, 'php');
  await typeText('@');
  await typeText('\n');
  await waitFor(() => ed.document.getText().startsWith('<!DOCTYPE html>'), 'HTML template', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText().slice(0, 80))}`); });
  const code = await open('tpl-code.php', '<?php\n\n');
  place(code, 1, 0);
  await typeText('@');
  await typeText('\n');
  await sleep(800);
  assert.ok(!code.document.getText().includes('<!DOCTYPE'), JSON.stringify(code.document.getText()));
});

test('PHP: tags auto-close in the HTML part, never inside PHP code', async () => {
  const ed = await open('close.php', '<?php if ($a > 1) { ?>\n\n<?php } ?>\n');
  place(ed, 1, 0);
  await typeChars('<section>');
  await waitFor(() => ed.document.lineAt(1).text === '<section></section>', 'closing tag', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
  const code = await open('arrow.php', '<?php\n\n?>\n');
  place(code, 1, 0);
  await typeChars('echo "<b>" . $o->name;');
  await sleep(800);
  assert.strictEqual(code.document.lineAt(1).text, 'echo "<b>" . $o->name;');
});

test('PHP: CSS sync takes classes from the HTML and from echo, nothing from PHP code', async () => {
  fs.writeFileSync(path.join(ws, 'php.css'), 'body{\n}\n');
  const ed = await open('sync.php', '<link rel="stylesheet" href="php.css">\n<?php\n$class = "fake";\n?>\n<body>\n\n</body>\n');
  await ed.edit(b => b.insert(new vscode.Position(5, 0), '<div id="lista" class="<?= $c ?> karta2"></div>\n<?php while ($r = mysqli_fetch_row($q)) { echo "<p class=\'wynik\'>$r[0]</p>"; } ?>'));
  await ed.document.save();
  await waitFor(() => ['#lista', '.karta2', '.wynik'].every(s => read('php.css').includes(`${s}{`)), 'rules in php.css')
    .catch(() => { throw new Error(`php.css is ${JSON.stringify(read('php.css'))}`); });
  assert.ok(!/fake|\.echo|\.c\{|\$/.test(read('php.css')), read('php.css'));
});

// ---------- HTML → CSS sync and DOM scaffolding ----------

test('CSS sync: a new id and class are appended to styl.css on save', async () => {
  await writeSynced('styl.css', 'body{\n}\n');
  const ed = await open('sync.html', '<link rel="stylesheet" href="styl.css">\n<body>\n\n</body>\n');
  await ed.edit(b => b.insert(new vscode.Position(2, 0), '<div id="pudelko" class="karta"></div>'));
  await ed.document.save();
  await waitFor(() => /#pudelko\s*\{/.test(read('styl.css')) && /\.karta\s*\{/.test(read('styl.css')), 'rules in styl.css')
    .catch(() => { throw new Error(`styl.css is ${JSON.stringify(read('styl.css'))}`); });
});

test('CSS sync: class and id names with Polish letters are appended', async () => {
  await writeSynced('styl.css', 'body{\n}\n');
  const ed = await open('pl.html', '<link rel="stylesheet" href="styl.css">\n<body>\n\n</body>\n');
  await ed.edit(b => b.insert(new vscode.Position(2, 0), '<p class="główny środek" id="nagłówek"></p>'));
  await ed.document.save();
  await waitFor(() => ['.główny{', '.środek{', '#nagłówek{'].every(s => read('styl.css').includes(s)), 'Polish rules in styl.css')
    .catch(() => { throw new Error(`styl.css is ${JSON.stringify(read('styl.css'))}`); });
});

test('CSS sync: a page without <link> uses the stylesheet next to it, and Add Link links it', async () => {
  fs.mkdirSync(path.join(ws, 'nolink'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'nolink', 'styl4.css'), '* {\n}\n');
  const ed = await open('nolink/strona.html', '<html>\n<head>\n    <title>T</title>\n</head>\n<body>\n\n</body>\n</html>\n');
  await vscode.commands.executeCommand('notifications.clearAll');
  await ed.edit(b => b.insert(new vscode.Position(5, 0), '<section class="lewy"></section>'));
  await ed.document.save();
  await waitFor(() => read('nolink/styl4.css').includes('.lewy{'), 'rule in styl4.css')
    .catch(() => { throw new Error(`styl4.css is ${JSON.stringify(read('nolink/styl4.css'))}`); });
  assert.ok(!fs.existsSync(path.join(ws, 'nolink', 'styl.css')), 'no stray styl.css');
  await sleep(600);
  await acceptPrimary(); // Add Link
  await waitFor(() => read('nolink/strona.html').includes('    <link rel="stylesheet" href="styl4.css">\n</head>'), 'link in <head>')
    .catch(() => { throw new Error(`strona.html is ${JSON.stringify(read('nolink/strona.html'))}`); });
});

test('DOM scaffolding: saving generates the onclick handler from the inputs', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'sandbox', 'test.html'), 'utf8');
  const ed = await open('dom.html', html);
  await ed.edit(b => b.insert(new vscode.Position(0, 0), ' '));
  await ed.document.save();
  await waitFor(() => /function Oblicz\(\)/.test(ed.document.getText()), 'generated function')
    .catch(() => { throw new Error(`script part is ${JSON.stringify(ed.document.getText().slice(ed.document.getText().indexOf('<script')))}`); });
  assert.ok(/getElementById\("liczba1"\)\.value/.test(ed.document.getText()));
  assert.ok(!ed.document.isDirty, 'document should be saved, not dirty');
});

// ---------- Status bar menus and help ----------

const pageProblems = uri => vscode.languages.getDiagnostics(uri).filter(d => d.source === 'Workflow Optimizer');
const problemCodes = uri => pageProblems(uri).map(d => d.code).sort().join(',');
const waitProblems = (ed, codes, what) => waitFor(() => problemCodes(ed.document.uri) === codes, what, 8000)
  .catch(() => { throw new Error(`${what}: problems are "${problemCodes(ed.document.uri)}"`); });
/** Runs a quick fix the way the light bulb does: the action's edit, then its command. */
async function runFix(ed, code, title) {
  const d = pageProblems(ed.document.uri).find(x => x.code === code);
  assert.ok(d, `no ${code} problem`);
  const actions = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', ed.document.uri, d.range, vscode.CodeActionKind.QuickFix.value);
  const action = actions.find(a => a.title === title);
  assert.ok(action, `no "${title}" among: ${actions.map(a => a.title).join(' | ')}`);
  if (action.edit) await vscode.workspace.applyEdit(action.edit);
  if (action.command) await vscode.commands.executeCommand(action.command.command, ...(action.command.arguments ?? []));
}

test('Page check: problems are listed; quick fixes add doctype, lang, charset, </div>, alt and the stylesheet', async () => {
  fs.mkdirSync(path.join(ws, 'check'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'check', 'logo.png'), '');
  const ed = await open('check/strona.html', '<html>\n<head>\n    <title>T</title>\n    <link rel="stylesheet" href="css/styl.css">\n</head>\n<body>\n    <div id="baner">\n        <img src="logo.png">\n</body>\n</html>\n');
  await waitProblems(ed, 'alt,charset,doctype,lang,missing-file,unclosed', 'problems on open');
  await runFix(ed, 'doctype', 'Add <!DOCTYPE html>');
  await waitProblems(ed, 'alt,charset,lang,missing-file,unclosed', 'after doctype');
  await runFix(ed, 'lang', 'Add lang="pl"');
  await waitProblems(ed, 'alt,charset,missing-file,unclosed', 'after lang');
  await runFix(ed, 'charset', 'Add <meta charset="UTF-8">');
  await waitProblems(ed, 'alt,missing-file,unclosed', 'after charset');
  await runFix(ed, 'unclosed', 'Add </div> before </body>');
  await waitProblems(ed, 'alt,missing-file', 'after </div>');
  // The light bulb's preferred fix (Shift+Alt+. / Auto Fix) at the cursor: the alt snippet leaves the cursor inside alt="".
  const alt = pageProblems(ed.document.uri).find(d => d.code === 'alt');
  place(ed, alt.range.start.line, alt.range.start.character + 1);
  await vscode.commands.executeCommand('editor.action.autoFix');
  await waitFor(() => ed.document.getText().includes(' alt=""'), 'alt=""');
  await typeChars('logo');
  await runFix(ed, 'missing-file', 'Create "css/styl.css"');
  await waitFor(() => fs.existsSync(path.join(ws, 'check', 'css', 'styl.css')), 'css/styl.css created');
  await waitProblems(ed, '', 'no problems left');
  assert.strictEqual(ed.document.getText(), '<!DOCTYPE html>\n<html lang="pl">\n<head>\n    <meta charset="UTF-8">\n    <title>T</title>\n    <link rel="stylesheet" href="css/styl.css">\n</head>\n<body>\n    <div id="baner">\n        <img src="logo.png" alt="logo">\n    </div>\n</body>\n</html>\n');
});

test('Page check: duplicate id, misspelled image and letter case are fixed; PHP values are skipped; the setting turns it off', async () => {
  fs.mkdirSync(path.join(ws, 'check2', 'img'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'check2', 'img', 'kwiat.jpg'), '');
  fs.writeFileSync(path.join(ws, 'check2', 'Skrypt.js'), '');
  const ed = await open('check2/czesc.html', '<div id="menu"></div>\n<p id="menu"></p>\n<img src="img/kwiat.png" alt="">\n<script src="skrypt.js"></script>\n');
  await waitProblems(ed, 'duplicate-id,file-case,missing-file', 'problems on open');
  await runFix(ed, 'missing-file', 'Change to "img/kwiat.jpg"');
  await waitProblems(ed, 'duplicate-id,file-case', 'after the image');
  await runFix(ed, 'file-case', 'Change to "Skrypt.js"');
  await waitProblems(ed, 'duplicate-id', 'after the letter case');
  await runFix(ed, 'duplicate-id', 'Rename this id');
  await typeChars('opis');
  await expectText(ed, '<div id="menu"></div>\n<p id="opis"></p>\n<img src="img/kwiat.jpg" alt="">\n<script src="Skrypt.js"></script>\n', 'fixed page');
  await waitProblems(ed, '', 'no problems left');

  const php = await open('check2/lista.php', '<?php $plik = "a.jpg"; ?>\n<img src="<?= $plik ?>" alt="">\n<?php echo "<div>"; ?>\n</div>\n<img src="brak.png">\n');
  await waitProblems(php, 'alt,missing-file', 'PHP page problems');
  await set('enablePageCheck', false);
  await waitProblems(php, '', 'cleared by the setting');
  await set('enablePageCheck', undefined);
  await waitProblems(php, 'alt,missing-file', 'back with the setting on');
});

// ---------- JavaScript help ----------

const labelsOf = list => list.items.map(i => (typeof i.label === 'string' ? i.label : i.label.label));

test('JS check: a .js file is checked against the page that loads it; fixes and "Create function" land in the file', async () => {
  fs.mkdirSync(path.join(ws, 'js1'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'js1', 'index.html'), '<!DOCTYPE html>\n<html lang="pl">\n<head>\n    <meta charset="UTF-8">\n    <title>T</title>\n</head>\n<body>\n    <input id="liczba1">\n    <input id="liczba2">\n    <button onclick="oblicz()">Oblicz</button>\n    <p id="wynik"></p>\n    <script src="skrypt.js"></script>\n</body>\n</html>\n');
  const js = await open('js1/skrypt.js', "let a = document.getElementById('liczba1').value + document.getElementById('liczba2').value;\ndocument.getElementByID('wynk').innerHtml = a;\n");
  await waitProblems(js, 'js-missing-id,js-name,js-name,js-text-sum', 'JS problems');
  await runFix(js, 'js-missing-id', 'Change to "wynik"');
  await waitProblems(js, 'js-name,js-name,js-text-sum', 'after the id');
  await runFix(js, 'js-name', 'Change to "getElementById"');
  await waitProblems(js, 'js-name,js-text-sum', 'after getElementById');
  await runFix(js, 'js-name', 'Change to "innerHTML"');
  await runFix(js, 'js-text-sum', 'Wrap both in Number(…)');
  await waitProblems(js, '', 'no JS problems left');
  assert.strictEqual(js.document.getText(), "let a = Number(document.getElementById('liczba1').value) + Number(document.getElementById('liczba2').value);\ndocument.getElementById('wynik').innerHTML = a;\n");
  await js.document.save();

  const page = await open('js1/index.html', read('js1/index.html'));
  await waitProblems(page, 'handler-missing', 'onclick without a function');
  await runFix(page, 'handler-missing', 'Create function oblicz() in skrypt.js');
  await waitFor(() => vscode.window.activeTextEditor.document.fileName.endsWith('skrypt.js') && js.document.getText().includes('function oblicz()'), 'function added to skrypt.js');
  await sleep(300); // the cursor is placed in the body a moment after the text appears
  await typeChars('pokaz();');
  await expectText(js, "let a = Number(document.getElementById('liczba1').value) + Number(document.getElementById('liczba2').value);\ndocument.getElementById('wynik').innerHTML = a;\n\nfunction oblicz() {\n    pokaz();\n}\n", 'function body typed');
  await waitProblems(page, '', 'page sees the new function');
});

test('JS check in a page: <script> in <head> moved to the end of <body>; onclick="pokaz" gets ()', async () => {
  const ed = await open('js-head.html', '<!DOCTYPE html>\n<html lang="pl">\n<head>\n    <meta charset="UTF-8">\n    <title>T</title>\n    <script>\n        function pokaz() {}\n        document.getElementById(\'wynik\').innerHTML = 1;\n    </script>\n</head>\n<body>\n    <button onclick="pokaz">x</button>\n    <p id="wynik"></p>\n</body>\n</html>\n');
  await waitProblems(ed, 'handler-no-call,script-too-early', 'page problems');
  await runFix(ed, 'handler-no-call', 'Change to "pokaz()"');
  await waitProblems(ed, 'script-too-early', 'after ()');
  await runFix(ed, 'script-too-early', 'Move this <script> to the end of <body>');
  await waitProblems(ed, '', 'no problems left');
  assert.strictEqual(ed.document.getText(), '<!DOCTYPE html>\n<html lang="pl">\n<head>\n    <meta charset="UTF-8">\n    <title>T</title>\n</head>\n<body>\n    <button onclick="pokaz()">x</button>\n    <p id="wynik"></p>\n    <script>\n        function pokaz() {}\n        document.getElementById(\'wynik\').innerHTML = 1;\n    </script>\n</body>\n</html>\n');
});

test('JS suggestions: page ids in getElementById(\'…\'), classes after querySelector(\'., functions in onclick="…", exam snippets', async () => {
  const ed = await open('js-suggest.html', '<body>\n    <div id="wynik" class="kafelek"></div>\n    <input id="imie">\n    <button onclick=""></button>\n    <script>\n        function oblicz() {}\n        \n    </script>\n</body>\n');
  const at = async (line, ch, trigger) => labelsOf(await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', ed.document.uri, new vscode.Position(line, ch), trigger));
  assert.ok((await at(3, 21, '"')).includes('oblicz()'), 'functions in onclick');
  await ed.edit(b => b.insert(new vscode.Position(6, 8), "let w = document.querySelector('."));
  const classes = await at(6, ed.document.lineAt(6).text.length, '.');
  assert.ok(classes.includes('kafelek') && !classes.includes('wynik') && !classes.includes('#wynik'), `items: ${classes.slice(0, 10)}`);
  await ed.edit(b => b.delete(new vscode.Range(6, 8, 6, ed.document.lineAt(6).text.length)));
  const snippets = await at(6, 8);
  for (const s of ['getById', 'numberFromInput', 'onClick', 'randomInt', 'addElement']) assert.ok(snippets.includes(s), `snippet ${s}`);
  // Typed for real: the page's ids come up inside the quotes and Enter takes one.
  await ed.edit(b => b.insert(new vscode.Position(6, 8), 'document.getElementById('));
  place(ed, 6, ed.document.lineAt(6).text.length);
  await acceptSuggestionAfter(() => typeText("'"));
  await waitFor(() => /getElementById\('(imie|wynik)'?\)?/.test(ed.document.lineAt(6).text), 'an id inserted')
    .catch(() => { throw new Error(`line is ${JSON.stringify(ed.document.lineAt(6).text)}`); });
});

test('JS: "switch(" alone on a line inserts switch with case and default', async () => {
  const ed = await open('tpl-switch.js', '');
  await typeChars('switch(');
  await waitFor(() => ed.document.getText().includes('default:'), 'switch template');
  await sleep(300); // the snippet's first field is selected a moment after the text appears
  await typeChars('ocena');
  await nextField();
  await typeChars('5');
  await nextField();
  await typeChars('alert(1);');
  await expectText(ed, 'switch (ocena) {\n    case 5:\n        alert(1);\n        break;\n    default:\n        break;\n}', 'switch filled in');
});

// ---------- Forms, PHP and SQL ----------

test('Form check: "Create zapisz.php" writes a file that reads the fields; Add name; method follows what PHP reads', async () => {
  fs.mkdirSync(path.join(ws, 'form1'), { recursive: true });
  const page = await open('form1/index.html', '<!DOCTYPE html>\n<html lang="pl">\n<head>\n    <meta charset="UTF-8">\n    <title>T</title>\n</head>\n<body>\n    <form action="zapisz.php">\n        <input type="text" name="imie">\n        <input type="email" id="email">\n        <input type="submit" value="Wyślij">\n    </form>\n</body>\n</html>\n');
  await waitProblems(page, 'field-no-name,form-action-missing', 'form problems');
  await runFix(page, 'form-action-missing', 'Create "zapisz.php" that reads the form\'s fields');
  const php = path.join(ws, 'form1', 'zapisz.php');
  await waitFor(() => fs.existsSync(php) && vscode.window.activeTextEditor.document.fileName.endsWith('zapisz.php'), 'zapisz.php created and shown');
  const phpEd = vscode.window.activeTextEditor;
  await waitFor(() => phpEd.document.getText() === "<?php\n$imie = $_GET['imie'];\n\n?>\n", 'skeleton text')
    .catch(() => { throw new Error('skeleton is ' + JSON.stringify(phpEd.document.getText())); });
  await vscode.window.showTextDocument(page.document);
  await waitProblems(page, 'field-no-name', 'only the unnamed field left');
  await runFix(page, 'field-no-name', 'Add name');
  await vscode.commands.executeCommand('leaveSnippet');
  await waitProblems(page, '', 'no form problems');
  assert.ok(page.document.getText().includes('<input type="email" id="email" name="email">'));
  // The PHP file now reads $_POST and a misspelled key: the page is told to send with POST, PHP gets the right key.
  const phpEdit = new vscode.WorkspaceEdit();
  phpEdit.replace(phpEd.document.uri, new vscode.Range(0, 0, phpEd.document.lineCount, 0), "<?php\n$imie = $_POST['imie'];\n$mail = $_POST['e-mail'];\n?>\n");
  await vscode.workspace.applyEdit(phpEdit);
  await waitProblems(page, 'form-method', 'page: method');
  await waitProblems(phpEd, 'form-field-missing,form-method', 'PHP: key and method');
  await runFix(phpEd, 'form-field-missing', 'Change to "email"');
  await runFix(page, 'form-method', 'Add method="post"');
  await waitProblems(page, '', 'page fixed');
  await waitProblems(phpEd, '', 'PHP fixed');
  assert.ok(page.document.getText().includes('<form action="zapisz.php" method="post">'));
});

test('mysqli check: a query never sent and a connection never closed are fixed', async () => {
  const ed = await open('mysqli-check.php', '<?php\n$conn = mysqli_connect(\'localhost\', \'root\', \'\', \'sklep\');\n$sql = "SELECT * FROM produkty";\n?>\n');
  await waitProblems(ed, 'mysqli-close,sql-not-sent', 'mysqli problems');
  await runFix(ed, 'sql-not-sent', 'Add $wynik = mysqli_query($conn, $sql);');
  await waitProblems(ed, 'mysqli-close', 'after mysqli_query');
  await runFix(ed, 'mysqli-close', 'Add mysqli_close($conn); at the end');
  await waitProblems(ed, '', 'no mysqli problems');
  assert.strictEqual(ed.document.getText(), '<?php\n$conn = mysqli_connect(\'localhost\', \'root\', \'\', \'sklep\');\n$sql = "SELECT * FROM produkty";\n$wynik = mysqli_query($conn, $sql);\nmysqli_close($conn);\n?>\n');
});

test('SQL help: tables and columns of the .sql file in PHP strings, SQL templates, the mysqli template', async () => {
  fs.mkdirSync(path.join(ws, 'sql1'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'sql1', 'baza.sql'), 'CREATE TABLE klienci (\n  id int NOT NULL,\n  imie varchar(50),\n  PRIMARY KEY (id)\n);\n');
  const ed = await open('sql1/lista.php', '<?php\n$sql = "SELECT * FROM ";\n$q = "SELECT  FROM klienci";\n\n?>\n');
  const at = async (line, ch, trigger) => labelsOf(await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', ed.document.uri, new vscode.Position(line, ch), trigger));
  await waitFor(async () => (await at(1, 22)).includes('klienci'), 'table after FROM', 8000);
  const columns = await at(2, 13);
  assert.ok(columns.includes('imie') && columns.includes('id') && !columns.includes('klienci'), 'columns: ' + columns.slice(0, 10));
  const php = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', ed.document.uri, new vscode.Position(3, 0));
  const mysqli = php.items.find(i => (typeof i.label === 'string' ? i.label : i.label.label) === 'mysqli' && i.kind === vscode.CompletionItemKind.Snippet);
  assert.ok(mysqli, 'mysqli template');
  place(ed, 3, 0);
  await ed.insertSnippet(mysqli.insertText);
  await waitFor(() => ed.document.getText().includes("$conn = mysqli_connect('localhost', 'root', '', 'database');\n$sql = \"SELECT * FROM table\";\n$wynik = mysqli_query($conn, $sql);"), 'mysqli template text')
    .catch(() => { throw new Error('text is ' + JSON.stringify(ed.document.getText())); });
  const sqlEd = await open('sql1/zapytania.sql', '\n');
  const tpl = labelsOf(await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', sqlEd.document.uri, new vscode.Position(0, 0)));
  for (const l of ['SELECT', 'SELECT JOIN', 'INSERT INTO', 'CREATE TABLE', 'GRANT']) assert.ok(tpl.includes(l), 'SQL template ' + l);
});

// ---------- Ctrl+. in every language (v0.13.0) ----------
const SKELETON = body => `<!DOCTYPE html>\n<html lang="pl">\n<head>\n    <meta charset="UTF-8">\n    <title>T</title>\n</head>\n<body>\n${body}</body>\n</html>\n`;
/** What Ctrl+. offers at the start of the file (no problem there). */
const fileActions = ed => vscode.commands.executeCommand('vscode.executeCodeActionProvider', ed.document.uri, new vscode.Range(0, 0, 0, 0));
async function fixAllInFile(ed) {
  const actions = await fileActions(ed);
  const action = actions.find(a => a.title.startsWith('Workflow Optimizer: fix all'));
  assert.ok(action, 'no "fix all" among: ' + actions.map(a => a.title).join(' | '));
  await vscode.commands.executeCommand(action.command.command, ...(action.command.arguments ?? []));
}

test('CSS check: Ctrl+. "fix all" corrects a property, a missing ";", a unit and an id selector of the page', async () => {
  fs.mkdirSync(path.join(ws, 'css2'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'css2', 'strona.html'), SKELETON('    <link rel="stylesheet" href="styl.css">\n    <div id="baner">x</div>\n'));
  const ed = await open('css2/styl.css', 'baner {\n    colr: red\n    width: 100pz;\n}\n');
  await waitProblems(ed, 'css-property,css-selector,css-semicolon,css-unit', 'CSS problems');
  await runFix(ed, 'css-property', 'Change to "color"');
  await waitProblems(ed, 'css-selector,css-semicolon,css-unit', 'after one quick fix');
  await fixAllInFile(ed);
  await expectText(ed, '#baner {\n    color: red;\n    width: 100px;\n}\n', 'CSS after fix all');
  await waitProblems(ed, '', 'no CSS problems');
  const titles = (await fileActions(ed)).map(a => a.title);
  assert.ok(titles.includes('Workflow Optimizer: no problems found in this file'), 'clean file: ' + titles.join(' | '));
});

test('HTML check: a misspelled tag is renamed with its end tag; attributes, types and <style> CSS are fixed all at once', async () => {
  fs.mkdirSync(path.join(ws, 'html2'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'html2', 'kot.png'), '');
  const ed = await open('html2/strona.html', SKELETON('    <style>\n        p { text-align: middle; }\n    </style>\n    <dvi clas="a">\n        <img scr="kot.png" alt="">\n        <input type="txt" name="x">\n    </dvi>\n'));
  await waitProblems(ed, 'css-value,html-attr,html-attr,html-tag,html-tag,html-type', 'HTML problems');
  await runFix(ed, 'html-tag', 'Change to <div>');
  await waitFor(() => !ed.document.getText().includes('dvi'), 'both tags renamed', 8000);
  await fixAllInFile(ed);
  await expectText(ed, SKELETON('    <style>\n        p { text-align: center; }\n    </style>\n    <div class="a">\n        <img src="kot.png" alt="">\n        <input type="text" name="x">\n    </div>\n'), 'HTML after fix all');
  await waitProblems(ed, '', 'no HTML problems');
});

test('PHP check: fix all adds ";" and quotes, corrects echo, and checks the SQL string against the .sql file', async () => {
  fs.mkdirSync(path.join(ws, 'php2'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'php2', 'baza.sql'), 'CREATE TABLE uczniowie (\n  id INT,\n  imie VARCHAR(50)\n);\n');
  const ed = await open('php2/zapis.php', '<?php\n$conn = mysqli_connect(\'localhost\', \'root\', \'\', \'szkola\');\n$imie = $_POST[imie]\n$sql = "SLECT * FORM uczniowie WHERE imie = $imie";\n$wynik = mysqli_query($conn, $sql);\nehco $imie;\nmysqli_close($conn);\n?>\n');
  await waitProblems(ed, 'php-key-quotes,php-keyword,php-semicolon,sql-keyword,sql-keyword,sql-text-quotes', 'PHP problems');
  await fixAllInFile(ed);
  await expectText(ed, '<?php\n$conn = mysqli_connect(\'localhost\', \'root\', \'\', \'szkola\');\n$imie = $_POST[\'imie\'];\n$sql = "SELECT * FROM uczniowie WHERE imie = \'$imie\'";\n$wynik = mysqli_query($conn, $sql);\necho $imie;\nmysqli_close($conn);\n?>\n', 'PHP after fix all');
  await waitProblems(ed, '', 'no PHP problems');
});

test('SQL check: a .sql file gets ";", keywords, quotes, a column and IS NULL fixed; fix all is also a source action', async () => {
  fs.mkdirSync(path.join(ws, 'sql2'), { recursive: true });
  const ed = await open('sql2/baza.sql', 'CREATE TABLE klienci (\n  id INT,\n  imie VARCHAR(50)\n)\nINSERT INTO klienci (id, imie) VAULES (1, Jan);\nSLECT imei FROM klienci WHERE imie = NULL;\n');
  await waitProblems(ed, 'sql-column,sql-keyword,sql-keyword,sql-null,sql-semicolon,sql-text-quotes', 'SQL problems');
  const source = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', ed.document.uri, new vscode.Range(0, 0, 0, 0), 'source.fixAll');
  const onSave = source.find(a => a.title === 'Workflow Optimizer: fix all problems in this file');
  assert.ok(onSave && onSave.edit, 'source.fixAll action: ' + source.map(a => a.title).join(' | '));
  await fixAllInFile(ed);
  await expectText(ed, 'CREATE TABLE klienci (\n  id INT,\n  imie VARCHAR(50)\n);\nINSERT INTO klienci (id, imie) VALUES (1, \'Jan\');\nSELECT imie FROM klienci WHERE imie IS NULL;\n', 'SQL after fix all');
  await waitProblems(ed, '', 'no SQL problems');
});

// Small projects full of typical beginner mistakes (test/e2e/silly/roundN): every file is fixed with one
// "fix all" and must then read exactly like expected/<file>. The pages, styles, scripts, PHP and .sql of a
// round check one another (ids, classes, tables and columns), the way they do in a real project folder.
for (const round of fs.readdirSync(path.join(__dirname, 'silly'))) {
  test(`Silly mistakes, ${round}: fix all turns each HTML, CSS, JS, PHP and SQL file into the corrected version`, async () => {
    const from = path.join(__dirname, 'silly', round);
    const dir = path.join(ws, `silly-${round}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(from)) if (f !== 'expected') fs.copyFileSync(path.join(from, f), path.join(dir, f));
    for (const f of fs.readdirSync(path.join(from, 'expected'))) {
      const want = fs.readFileSync(path.join(from, 'expected', f), 'utf8');
      const ed = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(path.join(dir, f)));
      if (want === ed.document.getText()) continue;
      await waitFor(() => pageProblems(ed.document.uri).length > 0, `${f}: problems`, 8000);
      await fixAllInFile(ed);
      await waitFor(() => ed.document.getText() === want, `${f} after fix all`, 8000).catch(() => {
        const got = ed.document.getText().split('\n');
        const line = want.split('\n').findIndex((l, i) => l !== got[i]);
        throw new Error(`${f}, line ${line + 1}: got ${JSON.stringify(got[line])}, expected ${JSON.stringify(want.split('\n')[line])}`);
      });
    }
  });
}

// ---------- HTML generators (run on purpose only) ----------

test('Generate Table: a 3x2 table with a header row at the cursor; Tab goes through the cells', async () => {
  const ed = await open('gen-table.html', '<body>\n    \n</body>\n');
  place(ed, 1, 4);
  await vscode.commands.executeCommand('workflowOptimizer.generateTable', { rows: 3, columns: 2, header: true });
  await expectText(ed, '<body>\n    <table>\n        <tr>\n            <th></th>\n            <th></th>\n        </tr>\n        <tr>\n            <td></td>\n            <td></td>\n        </tr>\n        <tr>\n            <td></td>\n            <td></td>\n        </tr>\n    </table>\n</body>\n', 'table');
  await typeChars('Imię');
  await nextField();
  await typeChars('Wiek');
  await nextField();
  await typeChars('Ala');
  assert.ok(ed.document.getText().includes('<th>Imię</th>\n            <th>Wiek</th>\n        </tr>\n        <tr>\n            <td>Ala</td>'));
});

test('Generate List: an <ol> goes on a new line below a line with text', async () => {
  const ed = await open('gen-list.html', '<p>Lista</p>\n');
  place(ed, 0, 3);
  await vscode.commands.executeCommand('workflowOptimizer.generateList', { type: 'ol', items: 2 });
  await expectText(ed, '<p>Lista</p>\n<ol>\n    <li></li>\n    <li></li>\n</ol>\n', 'list');
});

test('Generate Page Layout: blocks before </body>, CSS rules merged into the linked stylesheet', async () => {
  fs.mkdirSync(path.join(ws, 'layout'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'layout', 'styl.css'), 'body{\n    margin: 0;\n}\n\n#lewy{\n\n}\n');
  const ed = await open('layout/index.html', '<!DOCTYPE html>\n<html lang="pl">\n<head>\n    <link rel="stylesheet" href="styl.css">\n</head>\n<body>\n</body>\n</html>\n');
  place(ed, 0, 0);
  await vscode.commands.executeCommand('workflowOptimizer.generatePageLayout', { layout: 'two', widths: [25, 75] });
  await waitFor(() => ed.document.getText().includes('<footer id="stopka">'), 'layout HTML');
  assert.ok(ed.document.getText().includes('<body>\n    <header id="baner">\n        <h1></h1>\n    </header>\n    <main id="kontener">\n        <section id="lewy">\n            \n        </section>\n        <section id="prawy">\n            \n        </section>\n    </main>\n    <footer id="stopka">\n        \n    </footer>\n</body>'), JSON.stringify(ed.document.getText()));
  await waitFor(() => read('layout/styl.css').includes('#kontener'), 'layout CSS');
  const css = read('layout/styl.css');
  assert.ok(css.includes('#lewy{\n    width: 25%;\n}'), css);
  assert.ok(css.includes('#prawy {\n    width: 75%;\n}'), css);
  assert.ok(css.includes('#kontener {\n    display: flex;\n}'), css);
});

test('Generate Page Layout: a page without a stylesheet gets styl.css and its <link>', async () => {
  fs.mkdirSync(path.join(ws, 'layout2'), { recursive: true });
  const ed = await open('layout2/index.html', '<html>\n<head>\n    <title>T</title>\n</head>\n<body>\n    \n</body>\n</html>\n');
  place(ed, 5, 4);
  await vscode.commands.executeCommand('workflowOptimizer.generatePageLayout', { layout: 'three', widths: [20, 60, 20] });
  await waitFor(() => fs.existsSync(path.join(ws, 'layout2', 'styl.css')) && read('layout2/styl.css').includes('#srodkowy'), 'styl.css');
  await waitFor(() => ed.document.getText().includes('    <link rel="stylesheet" href="styl.css">\n</head>'), 'link');
  assert.ok(ed.document.getText().includes('<section id="srodkowy">'));
  assert.ok(read('layout2/styl.css').includes('#srodkowy {\n    width: 60%;\n}'));
});

async function withMenu(command, steps) {
  const done = vscode.commands.executeCommand(command);
  await sleep(700);
  try {
    await steps();
  } finally {
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
    await done;
  }
}
const acceptItem = () => vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
async function nextItem() {
  try {
    await vscode.commands.executeCommand('quickInput.next');
  } catch {
    await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
  }
}

test('Inline Helper menu ($(code)): toggles "Enable inline helper" and "Trigger inline helper" in place', async () => {
  await set('enableInlineHelper', true);
  await set('inlineTriggerMode', 'AUTO');
  await withMenu('workflowOptimizer.inlineHelperMenu', async () => {
    await acceptItem();
    await waitFor(() => cfg().get('enableInlineHelper') === false, 'inline helper off', 8000);
    await sleep(300);
    await acceptItem(); // the toggled item stays active, so this turns it back on
    await waitFor(() => cfg().get('enableInlineHelper') === true, 'inline helper on', 8000);
    await sleep(300);
    await nextItem();
    await acceptItem();
    await waitFor(() => cfg().get('inlineTriggerMode') === 'MANUAL', 'MANUAL mode', 8000);
  });
  await set('inlineTriggerMode', undefined);
  await set('enableInlineHelper', undefined);
});

test('Folder Access "Project folder" (default): no question; CSS goes into a new styl.css and the linked stylesheet, written at once; Undo puts everything back', async () => {
  await set('folderAccess', 'Project folder');
  try {
    const dir = path.join(ws, 'auto');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'base.css'), '.base{margin:0}\n');
    const page = '<!DOCTYPE html>\n<html>\n<head>\n    <title>T</title>\n    <link rel="stylesheet" href="base.css">\n</head>\n<body>\n    <div class="box">Hi</div>\n</body>\n</html>\n';
    const linked = page.replace('</head>', '    <link rel="stylesheet" href="styl.css">\n</head>');
    requests.length = 0;
    replies.push([
      '@@@ FILE auto/strona.html', linked,
      '@@@ FILE', 'auto/styl.css', '.box{color:red}', // the path on the next line, as Gemini Lite writes it
      '@@@ FILE auto/base.css', '.base{margin:0}\n.box{padding:4px}',
    ].join('\n'));
    const ed = await open('auto/strona.html', page);
    ed.selection = new vscode.Selection(7, 4, 7, 30);
    await vscode.commands.executeCommand('notifications.clearAll');
    const done = vscode.commands.executeCommand('workflowOptimizer.enhanceSelection', '@make the box red');
    await waitFor(() => fs.existsSync(path.join(dir, 'styl.css')) && ed.document.getText() === linked, 'styl.css created and linked without a question or a review', 10000);
    const system = requests[0].messages[0].content;
    assert.ok(system.includes('@@@ FILE') && system.includes('Never put new CSS in a <style> element'), 'folder prompt with the CSS-in-files rule');
    assert.ok(requests[0].messages[1].content.includes('--- FILE: auto/base.css ---'), 'the project is read');
    assert.strictEqual(read('auto/styl.css'), '.box{color:red}\n');
    await waitFor(() => read('auto/base.css') === '.base{margin:0}\n.box{padding:4px}\n', 'the linked stylesheet changed and saved');
    assert.ok(!changesTabOpen(), 'no review');
    await sleep(500);
    await acceptPrimary(); // Undo
    await done;
    await waitFor(() => !fs.existsSync(path.join(dir, 'styl.css')), 'styl.css deleted');
    await waitFor(() => ed.document.getText() === page, 'the page as it was');
    await waitFor(() => read('auto/base.css') === '.base{margin:0}\n', 'base.css as it was, on disk');
  } finally {
    await set('folderAccess', 'Ask');
    await vscode.commands.executeCommand('workflowOptimizer.revokeFolderAccess');
  }
});

test('Folder Access "Project folder": for a page in a subfolder, paths written relative to the page ("strona.html", "nowy.css") stay next to it', async () => {
  await set('folderAccess', 'Project folder');
  try {
    const dir = path.join(ws, 'podstrony');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'wyglad.css'), '.base{margin:0}\n');
    const page = '<!DOCTYPE html>\n<html>\n<head>\n    <title>T</title>\n    <link rel="stylesheet" href="wyglad.css">\n</head>\n<body>\n    <div class="box">Hi</div>\n</body>\n</html>\n';
    const linked = page.replace('</head>', '    <link rel="stylesheet" href="nowy.css">\n</head>');
    replies.push(['@@@ FILE strona.html', linked, '@@@ FILE nowy.css', '.box{color:red}', '@@@ FILE wyglad.css', '.base{margin:0}\n.box{padding:4px}'].join('\n'));
    const ed = await open('podstrony/strona.html', page);
    ed.selection = new vscode.Selection(7, 4, 7, 30);
    await vscode.commands.executeCommand('notifications.clearAll');
    const done = vscode.commands.executeCommand('workflowOptimizer.enhanceSelection', '@make the box red');
    await waitFor(() => fs.existsSync(path.join(dir, 'nowy.css')) && ed.document.getText() === linked, 'podstrony/nowy.css created and the page changed', 10000);
    await waitFor(() => read('podstrony/wyglad.css') === '.base{margin:0}\n.box{padding:4px}\n', 'the existing podstrony/wyglad.css changed');
    for (const f of ['strona.html', 'nowy.css', 'wyglad.css']) assert.ok(!fs.existsSync(path.join(ws, f)), `no ${f} in the project folder itself`);
    await sleep(500);
    await acceptPrimary(); // Undo
    await done;
    await waitFor(() => !fs.existsSync(path.join(dir, 'nowy.css')) && ed.document.getText() === page, 'everything as it was');
  } finally {
    await set('folderAccess', 'Ask');
    await vscode.commands.executeCommand('workflowOptimizer.revokeFolderAccess');
  }
});

test('Workflow Enhancer menu ($(remote-explorer)): toggles Status', async () => {
  await set('enableEnhancer', true);
  // Single-file mode unless a test allows a folder: no "allow folder access?" question.
  await vscode.commands.executeCommand('workflowOptimizer.revokeFolderAccess');
  await withMenu('workflowOptimizer.enhancerMenu', async () => {
    await acceptItem();
    await waitFor(() => cfg().get('enableEnhancer') === false, 'enhancer disabled', 8000);
    await sleep(300);
    await acceptItem();
    await waitFor(() => cfg().get('enableEnhancer') === true, 'enhancer enabled', 8000);
  });
});

test('Workflow Enhancer menu: "Enhancer Mode" opens the mode picker and changes the mode', async () => {
  await set('enhancerMode', 'Hybrid');
  await withMenu('workflowOptimizer.enhancerMenu', async () => {
    await nextItem(); // Enhancer Mode
    await acceptItem();
    await sleep(700);
    await acceptItem(); // first entry: Select
    await waitFor(() => cfg().get('enhancerMode') === 'Select', 'Select mode', 8000);
    await sleep(500); // the menu reopens
  });
});

test('Show Keyboard Shortcuts opens and closes', async () => {
  await withMenu('workflowOptimizer.showShortcuts', async () => {});
});

// ---------- Workflow Enhancer and inline helper against the fake provider ----------

async function enhance(ed, steps) {
  ed.selection = new vscode.Selection(0, 0, 1, 0);
  await vscode.commands.executeCommand('notifications.clearAll');
  const done = vscode.commands.executeCommand('workflowOptimizer.enhanceSelection', '@use flexbox');
  await steps();
  await done;
}
async function afterRequest(n) {
  await waitFor(() => requests.length >= n, `request ${n}`);
  await sleep(500);
}

/** Waits until the answer is in the editor, then closes "Workflow Enhancer changed the code." (the code stays). */
async function whenWritten(ed, text, what) {
  await waitFor(() => ed.document.getText() === text, what, 10000);
  await sleep(400);
  await vscode.commands.executeCommand('notifications.clearAll');
}

test('Workflow Enhancer, Preview first: Preview shows the code in the editor, Apply keeps it', async () => {
  await set('enhancerApply', 'Preview first');
  try {
    requests.length = 0;
    replies.push('.a{display:flex}');
    const ed = await open('enh.css', '.a{float:left}\n.b{}\n');
    await enhance(ed, async () => {
      await afterRequest(1);
      assert.strictEqual(ed.document.getText(), '.a{float:left}\n.b{}\n', 'nothing written before Preview');
      await acceptPrimary(); // Preview
      await waitFor(() => ed.document.getText() === '.a{display:flex}\n.b{}\n', 'preview in the editor');
      await sleep(400);
      await acceptPrimary(); // Apply
    });
    assert.strictEqual(ed.document.getText(), '.a{display:flex}\n.b{}\n');
    assert.ok(requests[0].messages[1].content.includes('Instruction: use flexbox'));
  } finally {
    await set('enhancerApply', undefined);
  }
});

test('Workflow Enhancer, Automatic: the answer is written into the code as it arrives; one Ctrl+Z restores the original', async () => {
  assert.strictEqual(cfg().get('enhancerApply'), 'Automatic', 'the default');
  requests.length = 0;
  const before = streamsDone;
  replies.push({ stream: ['.a{', 'display:', 'flex;', 'gap:8px', '}'], delayMs: 700 });
  const ed = await open('stream.css', '.a{float:left}\n.b{}\n');
  const seenWhileStreaming = [];
  await enhance(ed, async () => {
    await waitFor(() => {
      if (streamsDone === before) seenWhileStreaming.push(ed.document.getText());
      return streamsDone > before;
    }, 'the whole stream', 12000);
    await whenWritten(ed, '.a{display:flex;gap:8px}\n.b{}\n', 'the whole answer in the editor');
  });
  assert.ok(seenWhileStreaming.some(t => t === '.a{display:\n.b{}\n'), `part of the answer was in the code before it ended: ${JSON.stringify([...new Set(seenWhileStreaming)])}`);
  assert.strictEqual(requests[0].stream, true);
  await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  await vscode.commands.executeCommand('undo');
  await waitFor(() => ed.document.getText() === '.a{float:left}\n.b{}\n', 'one Ctrl+Z restores the original');
  await vscode.commands.executeCommand('redo');
  await waitFor(() => ed.document.getText() === '.a{display:flex;gap:8px}\n.b{}\n', 'Ctrl+Y brings the answer back');
  // What the user types next is a step of its own.
  ed.selection = new vscode.Selection(2, 0, 2, 0);
  await typeText('x');
  await waitFor(() => ed.document.getText().endsWith('.b{}\nx'), 'typed');
  await vscode.commands.executeCommand('undo');
  await waitFor(() => ed.document.getText() === '.a{display:flex;gap:8px}\n.b{}\n', 'Ctrl+Z undoes only the typing');
});

test('Workflow Enhancer, Automatic: Undo in the notification puts the original code back', async () => {
  requests.length = 0;
  replies.push('.a{display:flex}');
  const ed = await open('undo.css', '.a{float:left}\n.b{}\n');
  await enhance(ed, async () => {
    await waitFor(() => ed.document.getText() === '.a{display:flex}\n.b{}\n', 'the answer in the editor', 10000);
    await sleep(500);
    await acceptPrimary(); // Undo
  });
  await waitFor(() => ed.document.getText() === '.a{float:left}\n.b{}\n', 'original back');
});

test('Workflow Enhancer, Automatic: Cancel while the answer arrives puts the original code back', async () => {
  requests.length = 0;
  replies.push({ stream: ['.a{', 'display:', 'grid;', 'gap:1px', '}'], delayMs: 1500 });
  const ed = await open('cancel.css', '.a{float:left}\n.b{}\n');
  await enhance(ed, async () => {
    await waitFor(() => ed.document.getText().startsWith('.a{display:'), 'part of the answer in the code', 10000);
    await acceptPrimary(); // Cancel in the progress notification
  });
  await waitFor(() => ed.document.getText() === '.a{float:left}\n.b{}\n', 'original back after Cancel', 8000);
  await sleep(2500); // the rest of the stream must not be written
  assert.strictEqual(ed.document.getText(), '.a{float:left}\n.b{}\n');
});

test('Workflow Enhancer: a provider that is briefly overloaded (HTTP 503) is asked again by itself', async () => {
  requests.length = 0;
  replies.push({ status: 503, body: { error: { message: 'This model is currently experiencing high demand. Please try again later.' } } }, '.a{display:grid}');
  const ed = await open('busy.css', '.a{float:left}\n.b{}\n');
  await enhance(ed, async () => {
    await afterRequest(2);
    await whenWritten(ed, '.a{display:grid}\n.b{}\n', 'the answer after the automatic retry, with no error in between');
  });
  assert.deepStrictEqual(requests[0], requests[1]);
});

test('Workflow Enhancer: a failed request offers Retry, which succeeds', async () => {
  requests.length = 0;
  replies.push({ status: 400, body: { error: { message: 'temporary failure' } } }, '.a{display:grid}');
  const ed = await open('retry.css', '.a{float:left}\n.b{}\n');
  await enhance(ed, async () => {
    await afterRequest(1);
    assert.strictEqual(ed.document.getText(), '.a{float:left}\n.b{}\n');
    await acceptPrimary(); // Retry
    await afterRequest(2);
    await whenWritten(ed, '.a{display:grid}\n.b{}\n', 'the answer after Retry');
  });
  assert.deepStrictEqual(requests[0], requests[1]);
});

test('Workflow Enhancer: disabled in the menu means no request, and "Enable" turns it back on', async () => {
  requests.length = 0;
  await set('enableEnhancer', false);
  const ed = await open('off.css', '.a{float:left}\n');
  await enhance(ed, async () => {
    await sleep(600);
    await acceptPrimary(); // Enable
  });
  assert.strictEqual(requests.length, 0);
  await waitFor(() => cfg().get('enableEnhancer') === true, 'enhancer re-enabled', 8000);
});

// ---------- Folder access and attachments ----------

/** A one-page PDF with a text line per entry (Helvetica, no compression). */
function makePdf(lines) {
  const content = lines.map((l, i) => `BT /F1 14 Tf 20 ${120 - i * 20} Td (${l}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const PAGE = '<!DOCTYPE html>\n<html>\n<head>\n    <title>T</title>\n</head>\n<body>\n    <div class="box">Hi</div>\n</body>\n</html>\n';
const LINKED = PAGE.replace('</head>', '    <link rel="stylesheet" href="css/anim.css">\n</head>').replace('</body>', '    <script src="js/app.js" defer></script>\n</body>');
const FILES_REPLY = [
  '@@@ FILE page.html', LINKED,
  '@@@ FILE css/anim.css', '.box{animation:spin 1s linear infinite}',
  '@@@ FILE js/app.js', "document.querySelector('.box').title = 'hi';",
  '@@@ FILE ../escape.txt', 'nope',
].join('\n');

async function enhanceFiles(steps) {
  const ed = await open('page.html', PAGE);
  ed.selection = new vscode.Selection(6, 4, 6, 30);
  await vscode.commands.executeCommand('notifications.clearAll');
  const done = vscode.commands.executeCommand('workflowOptimizer.enhanceSelection', '@add a spinning animation in its own css file and a script in its own js file');
  await steps(ed);
  await done;
  return ed;
}

const changesTabOpen = () => vscode.window.tabGroups.all.some(g => g.tabs.some(t => t.label.startsWith('Workflow Enhancer: proposed changes')));

test('folder access, Preview first: Workflow Enhancer reads the project, shows all changes, and Apply creates and links css/js files', async () => {
  fs.writeFileSync(path.join(ws, 'base.css'), '.base{margin:0}\n');
  requests.length = 0;
  await vscode.commands.executeCommand('workflowOptimizer.allowFolderAccess', vscode.Uri.file(ws));
  await set('enhancerApply', 'Preview first');
  replies.push(FILES_REPLY);
  const ed = await enhanceFiles(async () => {
    await afterRequest(1);
    const [system, user] = requests[0].messages.map(m => m.content);
    assert.ok(system.includes('@@@ FILE'), 'folder prompt');
    assert.ok(user.includes('PROJECT FILES') && user.includes('CURRENT FILE: page.html'), 'project context');
    assert.ok(user.includes('⟦SELECTION⟧<div class="box">Hi</div>⟦/SELECTION⟧'), 'selection marked in the current file');
    assert.ok(user.includes('--- FILE: base.css ---\n.base{margin:0}'), 'other project files are read');
    await waitFor(changesTabOpen, 'changes editor', 4000);
    assert.ok(!fs.existsSync(path.join(ws, 'js', 'app.js')), 'nothing written before Apply');
    await sleep(400);
    await acceptPrimary(); // Apply
    await waitFor(() => fs.existsSync(path.join(ws, 'js', 'app.js')), 'js/app.js created', 6000);
  });
  assert.strictEqual(read('css/anim.css'), '.box{animation:spin 1s linear infinite}\n');
  assert.strictEqual(read('js/app.js'), "document.querySelector('.box').title = 'hi';\n");
  assert.ok(ed.document.getText().includes('<link rel="stylesheet" href="css/anim.css">'), ed.document.getText());
  assert.ok(ed.document.getText().includes('<script src="js/app.js" defer></script>'));
  assert.ok(!fs.existsSync(path.join(ws, '..', 'escape.txt')), 'nothing written outside the folder');
  assert.ok(!changesTabOpen(), 'changes editor closed');
  await set('enhancerApply', undefined);
});

test('folder access, Automatic: an answer that rewrites only the current page is written at once; Undo restores it', async () => {
  await vscode.commands.executeCommand('workflowOptimizer.allowFolderAccess', vscode.Uri.file(ws));
  requests.length = 0;
  const page = PAGE.replace('page.html', 'one.html');
  const rewritten = PAGE.replace('</head>', '    <link rel="stylesheet" href="base.css">\n</head>').replace('<div class="box">Hi</div>', '<div class="box big">Hi</div>');
  replies.push(`@@@ FILE one.html\n${rewritten}`);
  const ed = await open('one.html', page);
  ed.selection = new vscode.Selection(6, 4, 6, 30);
  await vscode.commands.executeCommand('notifications.clearAll');
  const done = vscode.commands.executeCommand('workflowOptimizer.enhanceSelection', '@make the box big and link base.css');
  await waitFor(() => ed.document.getText() === rewritten, 'the page rewritten without a review', 10000);
  assert.ok(!changesTabOpen(), 'no changes editor for the current file alone');
  await sleep(500);
  await acceptPrimary(); // Undo
  await done;
  await waitFor(() => ed.document.getText() === page, 'the page as it was');
  await vscode.commands.executeCommand('workflowOptimizer.revokeFolderAccess');
});

test('folder access, Preview first: closing the proposal writes nothing', async () => {
  for (const f of ['css/anim.css', 'js/app.js']) fs.rmSync(path.join(ws, f), { force: true });
  await vscode.commands.executeCommand('workflowOptimizer.allowFolderAccess', vscode.Uri.file(ws));
  await set('enhancerApply', 'Preview first');
  requests.length = 0;
  replies.push(FILES_REPLY.replace('anim.css', 'other.css'));
  await enhanceFiles(async () => {
    await afterRequest(1);
    await waitFor(changesTabOpen, 'changes editor', 4000);
    await sleep(400);
    await vscode.commands.executeCommand('notifications.clearAll'); // the Apply / Redo notification
  });
  assert.ok(!fs.existsSync(path.join(ws, 'css', 'other.css')));
  assert.ok(!changesTabOpen(), 'changes editor closed');
  await set('enhancerApply', undefined);
  await vscode.commands.executeCommand('workflowOptimizer.revokeFolderAccess');
});

test('attachments: a PDF and a TXT attached from the Explorer are sent with the request', async () => {
  fs.writeFileSync(path.join(ws, 'brief.pdf'), makePdf(['Project brief: hero section', 'Accent colour #ff6600']));
  fs.writeFileSync(path.join(ws, 'notes.txt'), 'Use rounded corners everywhere.');
  const pdf = vscode.Uri.file(path.join(ws, 'brief.pdf'));
  const txt = vscode.Uri.file(path.join(ws, 'notes.txt'));
  await vscode.commands.executeCommand('workflowOptimizer.attachFiles', pdf, [pdf, txt]);
  requests.length = 0;
  replies.push('.a{color:#ff6600;border-radius:8px}');
  const ed = await open('attach.css', '.a{}\n');
  ed.selection = new vscode.Selection(0, 0, 0, 4);
  await vscode.commands.executeCommand('notifications.clearAll');
  const done = vscode.commands.executeCommand('workflowOptimizer.enhanceSelection', '@style it from the brief');
  await afterRequest(1);
  await vscode.commands.executeCommand('notifications.clearAll');
  await done;
  await vscode.commands.executeCommand('workflowOptimizer.clearAttachments');
  const user = requests[0].messages[1].content;
  assert.ok(user.includes('--- ATTACHMENT: brief.pdf ---') && user.includes('Accent colour #ff6600'), user.slice(0, 600));
  assert.ok(user.includes('--- ATTACHMENT: notes.txt ---') && user.includes('Use rounded corners everywhere.'));
});

test('PHP: Workflow Enhancer gets the PHP rules and reads included files and the .sql file', async () => {
  fs.writeFileSync(path.join(ws, 'baza.sql'), 'CREATE TABLE produkty (id INT, nazwa TEXT, cena DECIMAL(6,2));');
  fs.writeFileSync(path.join(ws, 'db.php'), '<?php $conn = mysqli_connect("localhost", "root", "", "sklep"); ?>');
  await vscode.commands.executeCommand('workflowOptimizer.allowFolderAccess', vscode.Uri.file(ws));
  requests.length = 0;
  replies.push('<?php\n$q = mysqli_query($conn, "SELECT nazwa, cena FROM produkty");\n?>');
  const ed = await open('lista.php', '<?php include "db.php"; ?>\n<ul>\n\n</ul>\n');
  place(ed, 2, 0);
  await vscode.commands.executeCommand('notifications.clearAll');
  const done = vscode.commands.executeCommand('workflowOptimizer.enhanceSelection', '@list the products from the database');
  await afterRequest(1);
  await sleep(600);
  await vscode.commands.executeCommand('notifications.clearAll'); // "changed the code": the written code stays
  await done;
  await vscode.commands.executeCommand('workflowOptimizer.revokeFolderAccess');
  const [system, user] = requests[0].messages.map(m => m.content);
  assert.ok(system.includes('mysqli') && system.includes('PHP runs only in .php files'), 'PHP rules');
  assert.ok(user.includes('Language: php'));
  assert.ok(user.includes('--- FILE: db.php ---\n<?php $conn = mysqli_connect'), 'included file');
  assert.ok(user.includes('--- FILE: baza.sql ---\nCREATE TABLE produkty'), user.slice(0, 2000));
});

test('Inline helper in Hybrid mode goes to COP, not to the preferred provider', async () => {
  requests.length = 0;
  await set('enhancerMode', 'Hybrid');
  await set('inlineTriggerMode', 'MANUAL');
  const ed = await open('hybrid.html', '<ul>\n    ');
  place(ed, 1, 4);
  await vscode.commands.executeCommand('workflowOptimizer.triggerInlineHelper');
  await sleep(1500);
  assert.strictEqual(requests.length, 0);
  await set('inlineTriggerMode', undefined);
  await set('enhancerMode', 'Select');
});

test('Inline helper: Trigger Inline Helper shows a suggestion that Tab-commit inserts', async () => {
  requests.length = 0;
  await set('inlineTriggerMode', 'MANUAL');
  replies.push('<li>Punkt</li>');
  const ed = await open('inline.html', '<ul>\n    ');
  place(ed, 1, 4);
  await vscode.commands.executeCommand('workflowOptimizer.triggerInlineHelper');
  await afterRequest(1);
  await vscode.commands.executeCommand('editor.action.inlineSuggest.commit');
  await waitFor(() => ed.document.getText().includes('<li>Punkt</li>'), 'inline suggestion inserted', 8000)
    .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
  await set('inlineTriggerMode', undefined);
});

test('Inline helper AUTO: typing at the end of a line requests a suggestion after the delay', async () => {
  requests.length = 0;
  await set('inlineDelayMs', 150);
  replies.push('');
  const ed = await open('auto.html', '<ol>\n');
  place(ed, 1, 0);
  await typeChars('<li');
  await afterRequest(1);
  assert.ok(requests[0].messages[1].content.includes('<li'));
  await set('inlineDelayMs', undefined);
});

// ---------- CLD provider against the fake Messages API ----------

test('CLD: a key pasted into "CLD API Key" moves to encrypted storage and is verified with the CLD models list', async () => {
  await vscode.commands.executeCommand('notifications.clearAll');
  claudeRequests.length = 0;
  claudeReplies.push(claudeModels(['claude-opus-5-5', 'claude-haiku-5-5']));
  await set('CLD API Key', CLAUDE_KEY);
  await waitFor(() => cfg().inspect('CLD API Key')?.globalValue === '•••• saved (encrypted)', 'marker in the CLD field', 8000);
  await afterClaudeRequest(1);
  assert.strictEqual(claudeRequests[0].method, 'GET');
  assert.match(claudeRequests[0].url, /^\/v1\/models/);
  assert.strictEqual(claudeRequests[0].headers.authorization, `Bearer ${CLAUDE_KEY}`, 'the stored key is sent');
  assert.ok(!JSON.stringify(vscode.workspace.getConfiguration('workflowOptimizer').inspect('CLD API Key')).includes('sk-ant-'), 'no plain key left in settings');
});

test('CLD: the provider setting offers CLD; Workflow Enhancer writes the streamed CLD answer into the code', async () => {
  const provider = vscode.extensions.getExtension('workflow-optimizer.html-css-workflow-optimizer').packageJSON
    .contributes.configuration.properties['workflowOptimizer.selected/PreferredProvider'];
  assert.deepStrictEqual(provider.enum, ['GEM-3.5-f', 'GQ', 'CLD', 'COP', 'LOCAL']);
  await vscode.commands.executeCommand('workflowOptimizer.allowFolderAccess', vscode.Uri.file(ws));
  await set('selected/PreferredProvider', 'CLD');
  try {
    requests.length = 0;
    claudeRequests.length = 0;
    claudeReplies.push({ text: ['.a{', 'display:flex', '}'] });
    const ed = await open('cld.css', '.a{float:left}\n.b{}\n');
    await enhance(ed, async () => {
      await afterClaudeRequest(1);
      await whenWritten(ed, '.a{display:flex}\n.b{}\n', 'the CLD answer in the editor');
    });
    assert.strictEqual(ed.document.getText(), '.a{display:flex}\n.b{}\n');
    assert.strictEqual(requests.length, 0, 'LOCAL was not asked');
    const r = claudeRequests[0];
    assert.match(r.url, /^\/v1\/messages/);
    assert.strictEqual(r.headers.authorization, `Bearer ${CLAUDE_KEY}`);
    assert.strictEqual(r.body.model, 'claude-opus-5-5');
    assert.strictEqual(r.body.stream, true);
    assert.deepStrictEqual(r.body.output_config, { effort: 'medium' });
    assert.ok(!('temperature' in r.body), 'no sampling settings');
    assert.ok(r.body.messages[0].content.includes('Instruction: use flexbox'));
  } finally {
    await set('selected/PreferredProvider', 'LOCAL');
  }
});

test('CLD: Select Model lists the CLD models, and the picked one is used for the next request', async () => {
  await set('selected/PreferredProvider', 'CLD');
  try {
    claudeRequests.length = 0;
    claudeReplies.push(claudeModels(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']));
    const done = vscode.commands.executeCommand('workflowOptimizer.selectModel');
    await sleep(700);
    await acceptItem(); // CLD: the provider Workflow Enhancer uses first is listed first
    await afterClaudeRequest(1);
    await sleep(300);
    await nextItem(); // past "Provider default" to the first model: haiku-5-5
    await acceptItem();
    await done;
    claudeReplies.push({ text: ['<li>Trzy</li>'] });
    await set('inlineTriggerMode', 'MANUAL');
    const ed = await open('cld-inline.html', '<ul>\n    ');
    place(ed, 1, 4);
    await vscode.commands.executeCommand('workflowOptimizer.triggerInlineHelper');
    await afterClaudeRequest(2);
    await vscode.commands.executeCommand('editor.action.inlineSuggest.commit');
    await waitFor(() => ed.document.getText().includes('<li>Trzy</li>'), 'CLD inline suggestion inserted', 8000)
      .catch(() => { throw new Error(`document is ${JSON.stringify(ed.document.getText())}`); });
    const r = claudeRequests[1].body;
    assert.strictEqual(r.model, 'claude-haiku-5-5', 'the picked model');
    assert.deepStrictEqual(r.output_config, { effort: 'low' }, 'inline suggestions ask for little thinking');
    assert.ok(!('fallbacks' in r), 'no server-side fallback for Haiku 5.5');
  } finally {
    await set('inlineTriggerMode', undefined);
    await set('selected/PreferredProvider', 'LOCAL');
  }
});

test('Fallback: the order is COP, CLD, GEM, GQ, LOCAL; CLD answers first, and after a CLD limit the same request goes on to LOCAL', async () => {
  const mode = vscode.extensions.getExtension('workflow-optimizer.html-css-workflow-optimizer').packageJSON
    .contributes.configuration.properties['workflowOptimizer.enhancerMode'];
  assert.match(mode.enumDescriptions[mode.enum.indexOf('Fallback')], /COP first and switches to CLD, then GEM-3\.5-f, then GQ, then LOCAL/);
  // No GEM or GQ key here (the dummy GQ key from the settings migration is removed), so nothing reaches the internet.
  await set('GQ API Key', undefined);
  await sleep(800);
  claudeRequests.length = 0;
  claudeReplies.push(claudeModels(['claude-opus-5-5']));
  await set('CLD API Key', CLAUDE_KEY);
  await afterClaudeRequest(1); // the key is verified
  await waitFor(() => cfg().inspect('CLD API Key')?.globalValue === '•••• saved (encrypted)', 'CLD key stored', 8000);
  await vscode.commands.executeCommand('notifications.clearAll');
  await vscode.commands.executeCommand('workflowOptimizer.allowFolderAccess', vscode.Uri.file(ws));
  await set('enhancerMode', 'Fallback');
  try {
    requests.length = 0;
    claudeRequests.length = 0;
    claudeReplies.push({ text: ['.a{', 'display:grid', '}'] });
    const first = await open('fallback-cld.css', '.a{float:left}\n.b{}\n');
    await enhance(first, async () => {
      await afterClaudeRequest(1);
      await whenWritten(first, '.a{display:grid}\n.b{}\n', 'CLD answer in the editor');
    });
    assert.strictEqual(first.document.getText(), '.a{display:grid}\n.b{}\n');
    assert.strictEqual(requests.length, 0, 'LOCAL is not asked while CLD answers');

    claudeRequests.length = 0;
    claudeReplies.push({ status: 429, body: { type: 'error', error: { type: 'rate_limit_error', message: 'Number of requests has exceeded your rate limit' } } });
    replies.push('.a{display:block}');
    const second = await open('fallback-local.css', '.a{float:left}\n.b{}\n');
    await enhance(second, async () => {
      await afterRequest(1);
      await whenWritten(second, '.a{display:block}\n.b{}\n', 'LOCAL answer in the editor');
    });
    assert.strictEqual(second.document.getText(), '.a{display:block}\n.b{}\n');
    assert.strictEqual(claudeRequests.length, 1, 'CLD was asked once, before LOCAL');
    assert.strictEqual(requests.length, 1, 'then LOCAL got the same request');
    assert.strictEqual(requests[0].messages[1].content, claudeRequests[0].body.messages[0].content, 'the same request');
  } finally {
    await set('enhancerMode', 'Select');
  }
});

test('CLD: clearing "CLD API Key" deletes the stored key; Workflow Enhancer then asks for a key and sends nothing', async () => {
  await set('CLD API Key', undefined);
  await sleep(800);
  await set('selected/PreferredProvider', 'CLD');
  try {
    claudeRequests.length = 0;
    const ed = await open('cld-nokey.css', '.a{float:left}\n.b{}\n');
    await enhance(ed, async () => {
      await sleep(1500);
      await vscode.commands.executeCommand('notifications.clearAll');
    });
    assert.strictEqual(claudeRequests.length, 0);
    assert.strictEqual(ed.document.getText(), '.a{float:left}\n.b{}\n');
  } finally {
    await set('selected/PreferredProvider', 'LOCAL');
  }
});

// ---------- Error reports, sent to the real report server (server/error-report-server.js) on this computer ----------

const { createReportServer } = require('../../server/error-report-server.js');
const reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfo-reports-'));
const reportServer = createReportServer({ dir: reportsDir });
const savedReports = () => fs.readdirSync(reportsDir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(fs.readFileSync(path.join(reportsDir, f), 'utf8')));
const previewOpen = () => vscode.window.tabGroups.all.some(g => g.tabs.some(t => t.input instanceof vscode.TabInputText && t.input.uri.scheme === 'workflow-optimizer-report'));

test('Error reports: a Workflow Enhancer error is sent only after the preview and Send, without keys, e-mail or user name', async () => {
  const home = os.homedir();
  const fakeKey = `gsk_${'z'.repeat(32)}`;
  await vscode.commands.executeCommand('workflowOptimizer.allowFolderAccess', vscode.Uri.file(ws));
  requests.length = 0;
  replies.push({ status: 400, body: { error: { message: `bad request from local e2e: ${path.join(home, 'projekt', 'a.css')} mail someone@example.com key ${fakeKey}` } } });
  const ed = await open('report.css', '.a{float:left}\n.b{}\n');
  await enhance(ed, async () => {
    await afterRequest(1);
    await vscode.commands.executeCommand('notifications.clearAll'); // the error message (Retry / Send Report)
  });

  // Cancel: nothing is sent.
  let done = vscode.commands.executeCommand('workflowOptimizer.sendErrorReport');
  await sleep(700);
  await acceptItem(); // the newest error: Workflow Enhancer
  await sleep(500);
  await acceptItem(); // no description
  await waitFor(previewOpen, 'report preview');
  await sleep(300);
  await vscode.commands.executeCommand('notifications.clearAll'); // closes "Send this error report…?" without Send
  await done;
  await waitFor(() => !previewOpen(), 'preview closed');
  assert.strictEqual(savedReports().length, 0, 'nothing sent without Send');

  // Send: the server saves exactly what the preview showed.
  done = vscode.commands.executeCommand('workflowOptimizer.sendErrorReport');
  await sleep(700);
  await acceptItem();
  await sleep(500);
  await acceptItem();
  await waitFor(previewOpen, 'report preview');
  const shown = JSON.parse(vscode.window.activeTextEditor.document.getText());
  await sleep(300);
  await acceptPrimary(); // Send
  await done;
  await waitFor(() => savedReports().length === 1, 'report saved by the server');
  await waitFor(() => !previewOpen(), 'preview closed');
  const { id, report } = savedReports()[0];
  assert.match(id, /^[0-9a-f]{10}$/);
  assert.deepStrictEqual(report, shown, 'the server got what the preview showed');
  assert.strictEqual(report.feature, 'Workflow Enhancer');
  assert.strictEqual(report.extension, vscode.extensions.getExtension('workflow-optimizer.html-css-workflow-optimizer').packageJSON.version);
  assert.strictEqual(report.vscode, vscode.version);
  assert.deepStrictEqual(report.details, { enhancerMode: 'Select', provider: 'LOCAL', fileType: 'css' });
  assert.match(report.error, /bad request from local e2e/);
  assert.ok(report.error.includes(`~${path.sep}projekt`), report.error);
  assert.ok(report.error.includes('[email]') && report.error.includes('[key]'), report.error);
  for (const secret of [home, 'someone@example.com', fakeKey]) assert.ok(!JSON.stringify(report).includes(secret), `${secret} leaked`);
  assert.ok(!('description' in report));
  assert.ok(!JSON.stringify(report).includes('float:left'), 'no code');
});

// ---------- Exam practice ----------


test('Exam practice: it cannot start without its confirmation dialog, so AI stays on', async () => {
  // Folder access answered up front (as the Explorer menu does), so the Enhancer asks nothing here when run alone.
  await vscode.commands.executeCommand('workflowOptimizer.allowFolderAccess', vscode.Uri.file(ws));
  const ed = await open('exam.css', '.a{float:left}\n.b{}\n');
  // Extension tests may not show modal dialogs: the confirmation is refused, so the start must fail.
  const started = Promise.resolve(vscode.commands.executeCommand('workflowOptimizer.startExamPractice')).then(() => 'started', err => String(err));
  await sleep(1000);
  await acceptItem(); // 150 minutes
  assert.match(await started, /refused to show dialog/);
  requests.length = 0;
  replies.push('.a{display:flex}');
  await enhance(ed, async () => {
    await afterRequest(1);
    await vscode.commands.executeCommand('notifications.clearAll');
  });
  assert.strictEqual(requests.length, 1, 'AI still on');
});

// ---------- Runner ----------

async function cleanUp() {
  for (const doc of vscode.workspace.textDocuments.filter(d => d.isDirty && d.uri.scheme === 'file')) {
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
  await vscode.commands.executeCommand('notifications.clearAll');
}

exports.run = async function run() {
  ws = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const ext = vscode.extensions.getExtension('workflow-optimizer.html-css-workflow-optimizer');
  assert.ok(ext, 'extension not loaded');
  await ext.activate();
  const userValue = key => cfg().inspect(key)?.globalValue;
  await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
  await waitFor(() => userValue('apiKey') === undefined && userValue('GQ API Key'), 'settings migration', 20000).catch(() => {});
  migration = {
    provider: userValue('selected/PreferredProvider'),
    localEndpoint: userValue('LOCAL Endpoint'),
    gqKeyField: userValue('GQ API Key'),
    inlineProvider: userValue('inlineProvider'),
    endpoint: userValue('endpoint'),
    apiKey: userValue('apiKey'),
  };
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  await new Promise(r => claudeServer.listen(0, '127.0.0.1', r));
  await new Promise(r => reportServer.listen(0, '127.0.0.1', r));
  // Send Report goes to the report server above, never to the real one.
  process.env.WFO_ERROR_REPORT_URL = `http://127.0.0.1:${reportServer.address().port}/report`;
  // The CLD client (Anthropic SDK) sends its requests here, never to the real service.
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claudeServer.address().port}`;
  // Everything below talks to the fake server only: Select mode with LOCAL.
  await set('enhancerMode', 'Select');
  await set('selected/PreferredProvider', 'LOCAL');
  await set('LOCAL Endpoint', `http://127.0.0.1:${server.address().port}/v1/chat/completions`);
  await set('enableEnhancer', true);
  say(`VS Code ${vscode.version}, extension ${ext.packageJSON.version}`);

  let failed = 0;
  for (const [name, fn] of tests) {
    replies.length = 0;
    try {
      await fn();
      say(`PASS ${name}`);
    } catch (err) {
      failed++;
      say(`FAIL ${name}\n     ${String(err && err.message ? err.message : err).split('\n').join('\n     ')}`);
      const log = extensionLogTail();
      if (log) say(`     extension log:\n       ${log.split('\n').join('\n       ')}`);
    }
    await cleanUp();
  }
  server.close();
  claudeServer.close();
  reportServer.close();
  fs.rmSync(reportsDir, { recursive: true, force: true });
  say(`\n${tests.length - failed}/${tests.length} passed`);
  if (failed) throw new Error(`${failed} end-to-end test(s) failed`);
};
