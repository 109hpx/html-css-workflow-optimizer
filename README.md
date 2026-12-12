# HTML & CSS Workflow Optimizer

Lightweight productivity extension that removes repetitive HTML/CSS boilerplate and keeps your front-end files in sync.

## Features

- **Tag snippets** – `div`, `img`, `input`, `form`, `ol`, `ul`, `hr`, `script` with tab stops.
- **Smart tagging** – auto-closes tags, renames the closing tag with the opening one, and wraps existing text for `<b>`, `<strong>`, `<s>`, `<i>`, `<u>`.
- **Templates** – `@` + Enter in HTML inserts a page skeleton; `#` + Enter in CSS (or inside an HTML `<style>` block) inserts a base stylesheet. Works whether or not the suggestion list is already open.
- **HTML → CSS sync** – appends missing `#id{}` and `.class{}` rules to the linked stylesheet (or `styl.css` / `style.css`) and reports ids and classes no longer used in HTML.
- **DOM scaffolding** – on save, generates `function Handler(){ let id = document.getElementById("id").value; }` from `<input>` elements above an inline `<script>`.
- **Workflow Enhancer** – select code, press `Ctrl+Shift+Alt+R`, type `@instruction`, then choose **Preview** or **Dismiss**. Preview puts the proposal in the editor, highlighted (hover it to see the original), and asks again: **Apply** keeps it, **Redo** restores the original and asks for a new attempt with the same instruction. Closing the notification restores the original. If a request fails, **Retry** sends it again (plus **Set API Key** or **Select Model** when the error points there).
- **Inline helper** – optional inline suggestions (`AUTO` or `MANUAL`), also while the suggestion list is open. It has its own switch and works whether or not Workflow Enhancer is enabled.
- **Status bar** – `$(remote-explorer)` opens the Workflow Enhancer menu (status, mode, provider, API key); `$(code)` opens the Inline Helper menu (enable, trigger mode, delay). Toggles change in place.

## Keyboard shortcuts

Press `Ctrl+Shift+Alt+H` (**Workflow Optimizer: Show Keyboard Shortcuts**) for the full list, including typing triggers; picking an entry runs it.

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+Alt+R` | Workflow Enhancer on the selection |
| `Ctrl+Shift+Alt+Space` | Inline suggestion at the cursor |
| `Ctrl+Shift+Alt+H` | Show all shortcuts |

On macOS use `Cmd` instead of `Ctrl`. A keybinding can pass a fixed instruction to Workflow Enhancer:

```json
{ "key": "ctrl+alt+f", "command": "workflowOptimizer.enhanceSelection", "args": "convert this layout to flexbox" }
```

## Providers and Enhancer Mode

Providers: **GEM-3.5-f**, **GQ** (API key needed), **COP** (uses your sign-in in VS Code, no key) and **LOCAL** (a server on this computer, see `LOCAL Endpoint`).

| Enhancer Mode | Workflow Enhancer | Inline suggestions |
|---|---|---|
| **Select** | the selected provider | the selected provider |
| **Hybrid** (default) | the preferred provider | COP |
| **Fallback** | COP, then GEM-3.5-f, then GQ | COP |

In **Fallback** mode a provider that reports that its usage limit is reached (or has no key, or is not signed in) is skipped and the same request goes straight to the next one. A provider that hit its limit is tried last until the limit lifts. **Fallback Threshold** also moves a provider to the end once its reported usage passes that share of its limit; only GQ reports usage.

## API keys

Paste a key into its field in Settings (**GEM-3-5-f API Key**, **GQ API Key**, **LOCAL API Key**), or run **Workflow Optimizer: Set API Key**. Either way the key:

- is moved at once to VS Code's encrypted secret storage (OS keychain); the field only shows `•••• saved (encrypted)`, so `settings.json` and Settings Sync never hold the key;
- is kept separately per provider, so switching providers needs no re-entering;
- is verified right after saving.

Clearing a field, or **Workflow Optimizer: Remove API Key**, deletes the stored key. **Workflow Optimizer: Select Model** (Command Palette) picks another model of a provider, for example when one is retired. Settings of earlier versions (provider, endpoint, model, a plain-text key) are moved to the new ones on startup.

## Settings

| Setting | Default | Description |
|---|---|---|
| `workflowOptimizer.enable` | `true` | Enable Workflow Optimizer |
| `workflowOptimizer.enableEnhancer` | `false` | Enable Workflow Enhancer (Enhance Selection) |
| `workflowOptimizer.enhancerMode` | `Hybrid` | `Select`, `Hybrid` or `Fallback` |
| `workflowOptimizer.fallbackThreshold` | `75` | Fallback mode: % of a reported limit after which a provider goes last |
| `workflowOptimizer.selected/PreferredProvider` | `COP` | `GEM-3.5-f`, `GQ`, `COP` or `LOCAL` |
| `workflowOptimizer.GEM-3-5-f API Key` | `""` | Moved to encrypted storage when set |
| `workflowOptimizer.GQ API Key` | `""` | Moved to encrypted storage when set |
| `workflowOptimizer.LOCAL API Key` | `""` | Optional; moved to encrypted storage when set |
| `workflowOptimizer.LOCAL Endpoint` | `""` | LOCAL server address; empty uses port 11434 |
| `workflowOptimizer.enableInlineHelper` | `true` | Enable the inline helper |
| `workflowOptimizer.inlineTriggerMode` | `AUTO` | `AUTO` or `MANUAL` |
| `workflowOptimizer.inlineDelayMs` | `700` | AUTO mode: delay before a line suggestion, in ms |

The extension sets `html.autoClosingTags` to `false` by default to avoid duplicate closing tags.

## Testing

`npm run test:e2e` runs the end-to-end suite inside the installed VS Code (throwaway profile and workspace, other extensions disabled, providers faked by a local server). Set `VSCODE_EXE` to use another VS Code build.
