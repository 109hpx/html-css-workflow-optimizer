# HTML & CSS Workflow Optimizer

Lightweight productivity extension that removes repetitive HTML/CSS boilerplate and keeps your front-end files in sync.

## Features

- **Tag snippets** – `div`, `img`, `input`, `form`, `ol`, `ul`, `hr`, `script` with tab stops.
- **Smart tagging** – auto-closes tags, renames the closing tag with the opening one, and wraps existing text for `<b>`, `<strong>`, `<s>`, `<i>`, `<u>`.
- **Templates** – `@` + Enter in HTML inserts a page skeleton; `#` + Enter in CSS inserts a base stylesheet.
- **HTML → CSS sync** – appends missing `#id{}` and `.class{}` rules to the linked stylesheet (or `styl.css` / `style.css`) and reports ids and classes no longer used in HTML.
- **DOM scaffolding** – on save, generates `function Handler(){ let id = document.getElementById("id").value; }` from `<input>` elements above an inline `<script>`.
- **AI refactoring** – select code, press `Ctrl+Shift+Alt+R`, type `@instruction`, then choose **Preview** or **Dismiss**. Preview puts the proposal in the editor, highlighted (hover it to see the original), and asks again: **Apply** keeps it, **Redo** restores the original and asks the AI for a new attempt with the same instruction. Closing the notification restores the original.
- **Inline helper** – optional AI inline suggestions (`AUTO` or `MANUAL`).

## API keys

Run **Workflow Optimizer: Set API Key** (Ctrl+Shift+P), pick the provider and paste the key. Keys are:

- stored in VS Code's encrypted secret storage (OS keychain), never in `settings.json`, so Settings Sync does not upload them;
- kept separately per provider, so switching between Groq and Gemini needs no re-entering;
- verified right after saving.

**Workflow Optimizer: Select AI Model** remembers a model per provider. **Remove API Key** deletes a stored key. An existing plain-text `workflowOptimizer.apiKey` is offered for migration on startup.

## Settings

| Setting | Default | Description |
|---|---|---|
| `workflowOptimizer.enable` | `true` | Enable Workflow Optimizer |
| `workflowOptimizer.aiProvider` | `gemini-3.5-flash` | `gemini-3.5-flash`, `groq`, `copilot`, `local` |
| `workflowOptimizer.apiKey` | `""` | Plain-text fallback key; prefer **Set API Key** |
| `workflowOptimizer.enableInlineHelper` | `true` | Enable inline helper |
| `workflowOptimizer.inlineTriggerMode` | `AUTO` | `AUTO` or `MANUAL` |
| `workflowOptimizer.inlineDelayMs` | `700` | Inline helper delay in ms |
| `workflowOptimizer.endpoint` | `""` | Advanced: custom endpoint URL |
| `workflowOptimizer.model` | `""` | Advanced: one model id for every provider; prefer **Select AI Model** |

The extension sets `html.autoClosingTags` to `false` by default to avoid duplicate closing tags.
