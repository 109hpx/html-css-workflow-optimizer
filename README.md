# HTML & CSS Workflow Optimizer

Lightweight productivity extension that removes repetitive HTML/CSS boilerplate and keeps your front-end files in sync, in HTML and PHP pages.

## Features

- **Tag snippets** – `div`, `img`, `input`, `form`, `ol`, `ul`, `hr`, `script` with tab stops.
- **JavaScript templates** – in `.js` / `.ts` files and in `<script>` blocks of HTML and PHP pages, typing a keyword alone on a line and then `(` inserts a statement; Tab moves between the empty fields (`#` below), the cursor ends in the body, and `Ctrl+Z` restores what you typed:

  | Type | Inserts |
  |---|---|
  | `if(` (also `else if(`) | `if(# == #){ # }` |
  | `for(` | `for (let i = 0; i < #; i++) { # }` |
  | `while(` | `while (i < 10) { # i++; }` |
  | `do while` | `do { # i++; } while (i < 10);` |
  | `switch(` | `switch (#) { case #: # break; default: break; }` |

  Bodies use the editor's indentation. Nothing happens in comments or strings, after other code on the line, or for a `while(` that closes a `do { … }` block.
- **JavaScript suggestions** – in the suggestion list (`Ctrl+Space`), in `.js` files and `<script>` blocks:
  - inside `getElementById('…')` the page's ids (with their tags), inside `querySelector('#…')` / `('.…')` and `getElementsByClassName('…')` its ids and classes – for a `.js` file, from the pages next to it that load it;
  - in `onclick="…"` (and every `on…` attribute) the functions of the page's scripts;
  - snippets for the usual exam tasks: `getById`, `numberFromInput`, `textFromInput`, `showResult`, `onClick`, `checkedValue`, `isChecked`, `setStyle`, `toggleClass`, `addElement`, `randomInt`, `promptNumber`, `roundTo2`, `forArray`, `forOf`, `arraySum`, `everySecond`, `afterDelay`, `onPageLoad`, `switchCase`. Those that start with `getElementById` open the list of ids right away.

  Templates and suggestions are turned off with `workflowOptimizer.enableJsTemplates`.
- **Page check** – HTML, CSS, JavaScript, PHP and SQL files are checked as you type; problems appear underlined and in the Problems panel, and `Ctrl+.` (or the light bulb) offers a quick fix for each:

  | Problem | Quick fix |
  |---|---|
  | No `<!DOCTYPE html>`, no `lang` on `<html>`, no `<meta charset>` or `<title>` in `<head>` | Add it (`lang="pl"` or `"en"`; the title is left for you to type) |
  | `<img>` without `alt` | Add `alt=""` with the cursor inside |
  | The same `id` used twice | Select the second one for renaming |
  | An unclosed tag, or an end tag without an opening one | Add the end tag before the parent's end tag (or at the end), or remove the stray one (with its line, when it stands alone) |
  | An end tag one letter off: `<h1>Title</h2>`, `<ul> … </ol>`, `<td>1</th>` | Change to `</h1>`, `</ul>`, `</td>` |
  | A stylesheet, script or image that does not exist | Change to a file with a similar name, or create the missing CSS / JS file |
  | A file name whose letter case differs from the file (works on Windows, not on most servers) | Change to the real name |

  JavaScript is checked too, in `.js` files (against the pages next to them that load them) and in `<script>` blocks:

  | Problem | Quick fix |
  |---|---|
  | A DOM name with the wrong letter case or a typo: `getElementByID`, `innerHtml`, `lenght`, `Math.Random`, `parseint`, `.onClick`, `Document` | Change to the right name |
  | A misspelled global object: `consol.log`, `conosle.log`, `windoe.alert`, `Mathh.floor`, `localStorag` (not when the script defines that name) | Change to `console`, `window`, `Math`, `localStorage`… |
  | `getElementById('x')` / `querySelector('#x')` with an id (or class) no element of the page has | Change to a similar id; `#` in getElementById and `.` in getElementsByClassName are removed, a missing `#` / `.` in querySelector is added |
  | `onclick="oblicz()"` but no function `oblicz` in the page's scripts | Create the function (in the page's `<script>`, in the `.js` file it loads, or in a new `<script>`), with the cursor in its body |
  | `onclick="oblicz"` (the function is named, not called) | Add `()` |
  | `addEventListener('onclick', …)`, or `addEventListener('click', oblicz())` / `.onclick = oblicz()` | Change to `'click'`; remove the `()` |
  | `if (a = 5)` | Change to `==` or `===` |
  | `a.value + b.value` (gives `"23"`, not `5`) | Wrap both in `Number(…)` |
  | `.innerHTML` of an `<input>`, `.value` of a `<div>` or `<p>` (also through a variable: `var info = document.getElementById('info'); info.value = …`) | Change to `.value` / `.innerHTML` |
  | A script in `<head>` that reaches for elements before they exist (getElementById gives null) | Add `defer`, or move the `<script>` to the end of `<body>` |

  Forms and PHP are checked against each other (the PHP file and the pages next to it):

  | Problem | Quick fix |
  |---|---|
  | `<form action="zapisz.php">` and there is no `zapisz.php` | Change to a similar file, or create `zapisz.php` that already reads every field of the form (`$imie = $_POST['imie'];`) |
  | A field without `name` in a form sent to PHP (its value is not sent) | Add `name="…"` (the id is suggested) |
  | The PHP file reads `$_POST` but the form sends with GET (no `method` means GET), or the other way round | Add or change `method` in the form; in the PHP file, change `$_POST` to `$_GET` |
  | `$_POST['imię']` but no form field has that name | Change to a similar field name |
  | `mysqli_connect` without `mysqli_close` | Add `mysqli_close($conn);` at the end |
  | `$sql = "SELECT …"` never sent to the database | Add `$wynik = mysqli_query($conn, $sql);` below it |
  | `mysqli_query($sql, $conn)` or `mysqli_query($sql)` | Change to `mysqli_query($conn, $sql)` |
  | `mysqli_fetch_assoc($sql)` (the SQL text instead of the result) | Change to the result of `mysqli_query` |

  More HTML problems:

  | Problem | Quick fix |
  |---|---|
  | A misspelled tag: `<dvi>`, `<buton>`, `<tabel>` | Change to `<div>` (its end tag is renamed too) |
  | A misspelled attribute, or one the element does not take: `clas`, `scr`, `heigth`, `onclik`, `<img href>`, `<a src>`, `className` | Change to `class`, `src`, `height`, `onclick`, `href`… |
  | `<input type="txt">`, `<button type="sumbit">` | Change to `text` / `submit` |
  | `<label for="x">` and no element has `id="x"` | Change to a similar id |
  | `<script src="app.js" />` (the rest of the page is read as JavaScript) | Change to `<script src="app.js"></script>` |
  | `<link href="styl.css">` without `rel="stylesheet"` | Add `rel="stylesheet"` |
  | `src="img\kot.png"` (works on Windows only) | Change `\` to `/` |

  CSS is checked in `.css` files (with the ids and classes of the pages that link them), in `<style>` blocks and in `style="…"`:

  | Problem | Quick fix |
  |---|---|
  | A misspelled property: `colr`, `backround-color`, `widht`, or a space instead of `-`: `background color`, `font size` | Change to the right property |
  | A missing `;` before the next line, `=` instead of `:`, a missing `:` | Add `;` / change to `:` |
  | A wrong value: `text-align: middle`, `display: flexbox`, `border: 1px solidd red`, `text-decoration: underlined`, `!importnat` | Change to `center`, `flex`, `solid`, `underline`, `!important` |
  | A color that does not exist: `rede`, `#12345`, or a Polish name (`czerwony`, `niebieski`) | Change to `red`, `blue`… |
  | A number without a unit (`width: 100`), a space before the unit (`10 px`), a wrong unit (`100pz`) | Add `px`; remove the space; change to `px` |
  | `baner { … }` where the page has `id="baner"` / `class="baner"`, or a misspelled tag (`dvi`) | Change to `#baner` / `.baner` / `div` |
  | A missing `{` or `}`, or a `}` that closes nothing | Add or remove it |
  | `// comment` (not a comment in CSS: the next rule is lost) | Change to `/* comment */` |
  | The same property twice in one rule with different values | (a warning: the first one is never used) |

  PHP code is checked in `.php` files (variables and functions of `include`d files count as defined):

  | Problem | Quick fix |
  |---|---|
  | A line without `;` (PHP stops with a syntax error) | Add `;` |
  | A `)` missing before `;`: `strlen($imie;` | Add `)` |
  | A variable without `$`: `wiek = 18;` | Add `$` |
  | `ehco`, `pirnt`, a misspelled function (`strlenn`, `mysqli_fetch_asoc`) | Change to `echo`, `print`, `strlen`, `mysqli_fetch_assoc` |
  | `mysql_query`, `mysql_connect` (removed in PHP 7) | Change to `mysqli_…` |
  | `$_POST[imie]` (a key without quotes) | Change to `$_POST['imie']` |
  | `"Wynik: " + $x` (`+` adds numbers) | Change to `.` (and `+=` to `.=`) |
  | `if ($a = 5)` | Change to `==` |
  | `'Witaj $imie'` (single quotes print the name, not the value) | Change to double quotes |
  | `$imei` when only `$imie` gets a value | Change to `$imie` |
  | A `{` never closed, a `}` that closes nothing | Add `}` at the end / remove it |

  SQL is checked in `.sql` files and in PHP strings that hold a whole query (with the tables of the `.sql` files in the folder and the two above it):

  | Problem | Quick fix |
  |---|---|
  | A misspelled keyword: `SLECT`, `FORM`, `WHER`, `VAULES`, `INOT`, `ODRER` | Change to `SELECT`, `FROM`, `WHERE`… |
  | A table or column the `.sql` files do not have (`imei`, `u.nazwsko`) | Change to a similar name |
  | `WHERE imie = Jan` (a word that is no column, compared with a text column) | Change to `'Jan'` |
  | `WHERE a == 5` | Change to `=` |
  | `ORDER imie`, `GROUP klasa` | Add `BY` |
  | `LIKE 'A*'` (`*` is no wildcard in SQL) | Change to `'A%'` |
  | A `,` before `)` or `FROM`: `wiek INT,` as the last column, `SELECT a, b, FROM` | Remove it |
  | `WHERE x = NULL` (never true) | Change to `IS NULL` / `IS NOT NULL` |
  | A missing `;` between two statements in a `.sql` file | Add `;` |
  | `VALUES (1, Jan)` (text without quotes) | Change to `'Jan'` |
  | `WHERE imie = $imie` in PHP, for a text column | Change to `'$imie'` |
  | More or fewer values than columns in `INSERT` | (shown, with the columns) |

  **`Ctrl+.` anywhere in the file** offers *Workflow Optimizer: fix all problems in this file*: every problem with one sure fix is fixed at once (a few passes, since a fix may show the next problem); what needs your choice is left for its own `Ctrl+.`. In a file without problems the same menu says *no problems found in this file*. To fix everything when saving, add `"editor.codeActionsOnSave": { "source.fixAll.workflowOptimizer": "explicit" }` to your settings.

  Pages without `<html>` / `<head>` (parts for `include`) skip the structure checks; PHP values such as `src="<?= $file ?>"` and tags printed by PHP are not checked, and ids are not checked when PHP may print more of them. Turn it off with `workflowOptimizer.enablePageCheck`.
- **PHP and SQL help** – in the suggestion list (`Ctrl+Space`):
  - in PHP code: `mysqli` (connect, query, rows in a `while` loop, close), `mysqliInsert`, `mysqliRow`, `postValue`, `issetPost`;
  - in `.sql` files, and in PHP strings that hold SQL (`$sql = "…"`, `mysqli_query($conn, "…")`): statement templates (`SELECT`, `SELECT WHERE`, `SELECT ORDER BY`, `SELECT JOIN`, `SELECT COUNT GROUP BY`, `INSERT INTO`, `UPDATE`, `DELETE`, `CREATE TABLE`, `ALTER TABLE ADD`, `CREATE USER`, `GRANT`…);
  - the tables and columns of the workspace's `.sql` files (`CREATE TABLE`, also phpMyAdmin exports): tables after `FROM`, `JOIN`, `INTO`, `UPDATE`; the columns of the tables the statement names after `SELECT`, `WHERE`, `SET`, `BY`, and after `table.`.

  Turn it off with `workflowOptimizer.enablePhpSqlTemplates`.
- **HTML generators** – only on purpose, never while typing: right-click in an HTML or PHP page → **Generate HTML…** (or the Command Palette):
  - **Table** – rows x columns, with or without a `<th>` header row; Tab moves from cell to cell.
  - **List** – `<ul>` or `<ol>` with a number of items.
  - **Page layout** – banner, two or three panels (or a right panel split in two) and a footer, as in exam tasks: the blocks go at the cursor inside `<body>` (else before `</body>`), and `display: flex` with the widths you give goes into the page's stylesheet (filling empty rules from CSS sync; a page without a stylesheet gets `styl.css` and its `<link>`).

  A keybinding can skip the questions, for example `"command": "workflowOptimizer.generateTable", "args": { "rows": 4, "columns": 3, "header": true }` (`generateList`: `{ "type": "ol", "items": 5 }`; `generatePageLayout`: `{ "layout": "two" | "three" | "stacked", "widths": [30, 70] }`).
- **Exam practice** – **Workflow Optimizer: Start Exam Practice…** from the Command Palette only (no menu, no shortcut): pick the time limit (150 minutes is the INF.03 practical part) and confirm it in a dialog. While it runs:
  - a red **EXAM PRACTICE 2:29:59 LEFT · AI OFF** countdown sits at the far left of the status bar, and the Workflow Enhancer and inline helper icons are locked in warning colours;
  - Workflow Enhancer and inline suggestions are off, also after VS Code is restarted; templates, auto-closing and the page check keep working;
  - reminders come at 30, 10, 5 and 1 minute left.

  Click the countdown to check your pages so far, or to finish (confirmed in a dialog). Finishing, or the time running out, shows how many errors and warnings the page check still finds in every HTML, PHP, JavaScript, CSS and SQL file. VS Code's own chat is not turned off by this extension.
- **Smart tagging** – auto-closes tags, renames the closing tag with the opening one, and wraps existing text for `<b>`, `<strong>`, `<s>`, `<i>`, `<u>`.
- **Templates** – `@` + Enter in HTML inserts a page skeleton; `#` + Enter in CSS (or inside an HTML `<style>` block) inserts a base stylesheet. Works whether or not the suggestion list is already open.
- **HTML → CSS sync** – appends missing `#id{}` and `.class{}` rules (Polish and other non-ASCII names included) to the linked stylesheet and reports ids and classes no longer used in HTML. A page that links no stylesheet uses `styl.css` / `style.css` or another CSS file next to it (or in `css/`), else a new `styl.css`, and on save offers **Add Link** to put the `<link rel="stylesheet">` in its `<head>`.
- **DOM scaffolding** – on save, generates `function Handler(){ let id = document.getElementById("id").value; }` from `<input>` elements above an inline `<script>`.
- **Workflow Enhancer** – select code (or place the cursor where new code should go), press `Ctrl+Shift+Alt+R` and type `@instruction`. The answer is written into the code **while it arrives**, highlighted until it is complete (hover it to see the original); **Cancel** in the progress notification puts the original back. When it is done, the code stays: **Undo** in the notification (or one `Ctrl+Z`) restores the original, and **Redo** restores it and asks for a new attempt with the same instruction. If a request fails, the original comes back and **Retry** sends the request again (plus **Set API Key** or **Select Model** when the error points there). With **Enhancer Apply** set to `Preview first`, Workflow Enhancer waits for the whole answer and asks first: **Preview** shows it in the code, **Apply** keeps it, **Redo** asks again, and closing the notification restores the original.
- **Project files and attachments** – in an open folder, Workflow Enhancer reads the project, puts CSS and JavaScript into their own files (a new `styl.css` linked from the page, or the stylesheet the page already uses) and writes them at once, with **Undo**. PDF and text files can be attached as extra context. PDF and text files can be attached as extra context. See [Files and context](#files-and-context).
- **PHP pages** – templates, tag snippets, smart tagging, CSS sync, DOM scaffolding and the inline helper also work in `.php` files, in the HTML outside `<?php … ?>`. See [PHP pages](#php-pages).
- **Inline helper** – optional inline suggestions (`AUTO` or `MANUAL`), also while the suggestion list is open. It has its own switch and works whether or not Workflow Enhancer is enabled.
- **Error reports** – when Workflow Enhancer or another feature fails, **Send Report** (or **Workflow Optimizer: Send Error Report…**) sends the error to the extension's author, only after you have seen the whole report. See [Error reports](#error-reports).
- **Status bar** – `$(remote-explorer)` opens the Workflow Enhancer menu (status, mode, provider, folder access, attachments, API key); `$(code)` opens the Inline Helper menu (enable, trigger mode, delay). Toggles change in place.

## Keyboard shortcuts

Press `Ctrl+Shift+Alt+H` (**Workflow Optimizer: Show Keyboard Shortcuts**) for the full list, including typing triggers; picking an entry runs it.

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+Alt+R` | Workflow Enhancer on the selection, or at the cursor |
| `Ctrl+Shift+Alt+Space` | Inline suggestion at the cursor |
| `Ctrl+Shift+Alt+H` | Show all shortcuts |

On macOS use `Cmd` instead of `Ctrl`. A keybinding can pass a fixed instruction to Workflow Enhancer:

```json
{ "key": "ctrl+alt+f", "command": "workflowOptimizer.enhanceSelection", "args": "convert this layout to flexbox" }
```

## Files and context

**Folder access.** The **Folder Access** setting (`workflowOptimizer.folderAccess`) decides which files Workflow Enhancer may read, create and overwrite:

- **Project folder** (default) – the open folder (File → Open Folder) the file belongs to, without a question. A file outside any open folder is asked about first, as with **Ask**, because its folder could hold anything (such as Downloads).
- **Ask** – the first time Workflow Enhancer runs, it asks: **Allow** uses the workspace folder (or the file's folder when no folder is open), **Choose Folder…** picks another one, **Only This File** works on the current file only and does not ask again.
- **This file only** – never other files; CSS and JavaScript go inside the HTML.

An answer to the question, and a change made from the menu, is kept in memory until VS Code is closed (or the window is reloaded) and is never saved to disk; changing the setting starts afresh. Change it at any time from the folder button in the instruction box, the Workflow Enhancer menu (**Folder access**), **Workflow Optimizer: Workflow Enhancer Folder Access**, or by right-clicking a folder in the Explorer → **Allow Workflow Enhancer to Use This Folder**. **Revoke Workflow Enhancer Folder Access** goes back to single-file mode.

With folder access, Workflow Enhancer is told to keep CSS in `.css` files and JavaScript in `.js` files (never new `<style>` blocks, `style` attributes or inline scripts unless you ask for them), to add to the stylesheet or script the page already links, and otherwise to create one next to the page (such as `styl.css`) and link it. Paths are relative to the project folder; for a page in a subfolder, a path the model writes relative to the page (`styl.css` for `sklep/styl.css`) is put next to the page. Each request includes the list of project files, the current file with the selection marked, and the most relevant other files: stylesheets and scripts linked from the current page first, then pages that use the current stylesheet or script, then the nearest other text files. `node_modules`, `.git`, `out`, `dist`, `build`, `vendor` and hidden folders are skipped. The answer can then replace the selection, create files (for example `css/animations.css`, `js/app.js`) and overwrite existing ones, adding the `<link>` and `<script>` tags they need. Paths outside the allowed folder are refused.

**Writing the files.** With **Enhancer Apply** `Automatic` (default), an answer that writes files is written at once: new files are created, changed files are overwritten, and the notification says which (for example *Workflow Enhancer created styl.css and changed index.html.*). **Undo** deletes the created files and restores the others (a file you edited after the change is kept); **Redo** does that and asks again. With `Preview first`, the proposals open in one **Workflow Enhancer: proposed changes** editor that compares every file with its current content (new files against an empty one). **Apply** writes them all, **Redo** asks for a new attempt with the same instruction, and closing the notification writes nothing. Files that were not open are saved; files open in the editor are left for you to save (`Ctrl+Z` undoes the change there). Without folder access, CSS and JavaScript are put inside the HTML (`<style>`, `<script>`), and an answer that still asks for separate files offers to allow a folder.

**Attachments.** Attach PDF and text files (`.txt`, `.md`, `.csv`, `.json`, `.html`, `.css`, `.js`, …) with the paperclip button in the instruction box, the Workflow Enhancer menu (**Attachments**), **Workflow Optimizer: Attach Files to Workflow Enhancer**, or by right-clicking files in the Explorer. They are sent with every request until removed (**Remove Workflow Enhancer Attachments**) or VS Code is closed. PDF text is read locally with Mozilla PDF.js; scanned PDFs contain only images and have no text to read.

**Context Limit.** `workflowOptimizer.contextLimit` caps the characters of project files and attachments sent with a request (default 20,000 ≈ 5,000 tokens). Raise it for larger projects; lower it if a provider rejects requests as too large (GQ's free tier has small per-minute token limits). The instruction and the selected code are always sent. Within the limit come the file list, the current file, then attachments, then other project files; whatever no longer fits is cut or left out, with a warning for attachments.

## PHP pages

In `.php` files the extension works on the HTML part and leaves PHP code alone: `@` + Enter, tag snippets and auto-closing do nothing inside `<?php … ?>` (so `$a->b` or `@` stay as typed), and CSS sync reads ids and classes from the HTML and from HTML printed by PHP (`echo "<p class='total'>"`), never from PHP code.

Workflow Enhancer knows PHP: it keeps `<?php … ?>` blocks valid, uses mysqli for MySQL unless the code uses PDO, and with folder access reads `.php` files (included ones first) and `.sql` files, so table and column names come from your database dump. `.php` and `.sql` files can also be attached. If an answer puts PHP into an `.html` file, a warning says that it will not run there.

**No other extension is needed**, but PHP itself must be installed:

- VS Code checks PHP files with a PHP executable. Without one it shows *"Cannot validate since a PHP installation could not be found"*. Install PHP (for example with XAMPP, which also gives Apache and MySQL). XAMPP does not add PHP to PATH: when a `.php` file is opened, this extension finds `C:\xampp\php\php.exe` and offers to set `php.validate.executablePath` (**Use It**). You can also set it yourself, or turn the check off with `"php.validate.enable": false`.
- PHP runs only on a server: put the project in `C:\xampp\htdocs`, start Apache (and MySQL) in the XAMPP Control Panel and open `http://localhost/<folder>/index.php`. Opening the file directly or with a static preview shows the PHP code instead of running it.
- For richer PHP IntelliSense, an extension such as PHP Intelephense is optional.

## Providers and Enhancer Mode

Providers: **GEM-3.5-f**, **GQ**, **CLD** (API key needed), **COP** (uses your sign-in in VS Code, no key) and **LOCAL** (a server on this computer, see `LOCAL Endpoint`).

| Enhancer Mode | Workflow Enhancer | Inline suggestions |
|---|---|---|
| **Select** | the selected provider | the selected provider |
| **Hybrid** (default) | the preferred provider | COP |
| **Fallback** | COP, then CLD, then GEM-3.5-f, then GQ, then LOCAL | COP |

In **Fallback** mode a provider that reports that its usage limit is reached (or has no key, is not signed in, or cannot be reached, such as LOCAL when no server is running) is skipped and the same request goes straight to the next one. A provider that hit its limit is tried last until the limit lifts. A provider that is overloaded or briefly down (HTTP 500/502/503/504/529, for example *This model is currently experiencing high demand*) is asked again by itself after 1.5 s and 4 s; if it still cannot answer, Fallback mode goes on to the next provider, and the other modes show the error with **Retry**. **Fallback Threshold** also moves a provider to the end once its reported usage passes that share of its limit; GQ and CLD report usage.

Answers are streamed: the code appears in the editor as it arrives, and the progress notification shows how long Workflow Enhancer has waited and how many characters arrived. Models that think before answering can be silent for a while, so a request is given up only when nothing arrives for 3 minutes before the answer starts, or for 60 s in the middle of it. Cancel stops it at any time.

**GEM-3.5-f speed.** GEM-3.5-f requests every model of Gemini 3 and later with little thinking (`thinkingLevel: low`), which starts the answer within seconds. When the chosen model is overloaded (HTTP 503, *This model is currently experiencing high demand*), has reached its usage limit (HTTP 429; the Lite model has a limit of its own) or has not started answering after 12 s (no text yet, even when the server has already replied "200 OK"), its Lite model (`gemini-flash-lite-latest`) is asked at once with the same key, instead of waiting for the busy model again, and the busy model is skipped for the next 5 minutes. A Lite model that stays silent is asked once more. The status bar says when the Lite model answered.

**CLD** uses the `opus-5-5` model unless **Select Model** picks another (`sonnet-5-5` or `haiku-5-5` answer faster and cost less). Workflow Enhancer asks it for medium effort and inline suggestions for low effort, so short suggestions come quickly. When a model declines a request, CLD itself passes it on to the model it recommends for that kind of request (on the models that support this); if no model answers, the error says the request was declined. CLD requests go through the official SDK, which sends them to `ANTHROPIC_BASE_URL` when that environment variable is set (for example a company gateway). The key always comes from this extension's encrypted storage, never from `ANTHROPIC_API_KEY`.

## API keys

Paste a key into its field in Settings (**GEM-3-5-f API Key**, **GQ API Key**, **CLD API Key**, **LOCAL API Key**), or run **Workflow Optimizer: Set API Key**. Either way the key:

- is moved at once to VS Code's encrypted secret storage (OS keychain); the field only shows `•••• saved (encrypted)`, so `settings.json` and Settings Sync never hold the key;
- is kept separately per provider, so switching providers needs no re-entering;
- is verified right after saving.

Clearing a field, or **Workflow Optimizer: Remove API Key**, deletes the stored key. **Workflow Optimizer: Select Model** (Command Palette) picks another model of a provider, for example when one is retired. Settings of earlier versions (provider, endpoint, model, a plain-text key) are moved to the new ones on startup. Google keys are recognised in both formats (`AIza…` and the newer `AQ.…`), and CLD keys by `sk-ant-…`, so a key pasted into the wrong provider's field is pointed out.

## Settings

| Setting | Default | Description |
|---|---|---|
| `workflowOptimizer.enable` | `true` | Enable Workflow Optimizer |
| `workflowOptimizer.enableEnhancer` | `false` | Enable Workflow Enhancer (Enhance Selection) |
| `workflowOptimizer.enhancerMode` | `Hybrid` | `Select`, `Hybrid` or `Fallback` |
| `workflowOptimizer.enhancerApply` | `Automatic` | `Automatic`: the answer is written into the code while it arrives; `Preview first`: Preview, then Apply |
| `workflowOptimizer.fallbackThreshold` | `75` | Fallback mode: % of a reported limit after which a provider goes last |
| `workflowOptimizer.selected/PreferredProvider` | `COP` | `GEM-3.5-f`, `GQ`, `CLD`, `COP` or `LOCAL` |
| `workflowOptimizer.GEM-3-5-f API Key` | `""` | Moved to encrypted storage when set |
| `workflowOptimizer.GQ API Key` | `""` | Moved to encrypted storage when set |
| `workflowOptimizer.CLD API Key` | `""` | Moved to encrypted storage when set |
| `workflowOptimizer.LOCAL API Key` | `""` | Optional; moved to encrypted storage when set |
| `workflowOptimizer.LOCAL Endpoint` | `""` | LOCAL server address; empty uses port 11434 |
| `workflowOptimizer.enableInlineHelper` | `true` | Enable the inline helper |
| `workflowOptimizer.inlineTriggerMode` | `AUTO` | `AUTO` or `MANUAL` |
| `workflowOptimizer.inlineDelayMs` | `700` | AUTO mode: delay before a line suggestion, in ms |
| `workflowOptimizer.contextLimit` | `20000` | Characters of project files and attachments sent with a Workflow Enhancer request (min. 2000) |
| `workflowOptimizer.enableJsTemplates` | `true` | JavaScript `if(` / `for(` / `while(` / `switch(` / `do while` templates, id / class / function suggestions and exam snippets |
| `workflowOptimizer.enablePageCheck` | `true` | Code check with quick fixes in HTML, CSS, JavaScript, PHP and SQL (Ctrl+. anywhere fixes the whole file) |
| `workflowOptimizer.enablePhpSqlTemplates` | `true` | mysqli templates, SQL templates, and table / column suggestions from `.sql` files |

The extension sets `html.autoClosingTags` to `false` by default to avoid duplicate closing tags.

## Error reports

Nothing is sent unless you choose to. When Workflow Enhancer fails without a fix to suggest (such as **Set API Key**), or the model list cannot be loaded, the error message has a **Send Report** button. **Workflow Optimizer: Send Error Report…**, also in the Workflow Enhancer menu, lists the last 10 errors, including those from inline suggestions, CSS sync and the API key check. It can also send a description of a problem without an error.

Before anything is sent you can type what you were doing (optional). The full report then opens in a read-only editor, and you choose **Send** or **Cancel**.

A report holds:
- the extension, VS Code and OS versions, and the VS Code display language;
- the feature, the error message and when it happened;
- the Enhancer mode, the provider label and the file type (for example `css`);
- your description.

It never holds code, file contents or file names beyond what an error message itself says. Stored API keys, other key-like text, e-mail addresses and the user name in paths are removed first. If the report server cannot be reached, **Copy Report** puts the report on the clipboard instead.

The report server is `server/error-report-server.js`; `server/README.md` in the repository explains how to run it. Builds without a server address (`errorReportUrl` in `package.json`) show no **Send Report** button.

## Testing

`npm run test:e2e` runs the end-to-end suite inside the installed VS Code (throwaway profile and workspace, other extensions disabled, providers faked by local servers, CLD included). It includes three small projects full of typical beginner mistakes (`test/e2e/silly/round1–3`): every HTML, CSS, JavaScript, PHP and SQL file in them is fixed with one *fix all* and must then match `expected/`. Set `VSCODE_EXE` to use another VS Code build, `WFO_E2E_EXTENSION` to test an extracted `.vsix`, and `WFO_E2E_ONLY` to run only tests whose name contains that text.
