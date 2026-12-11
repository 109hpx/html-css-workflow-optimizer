# HTML & CSS Workflow Optimizer

Lightweight productivity extension that removes repetitive HTML/CSS boilerplate and keeps your front-end files in sync.

## Features

- **Tag snippets** – `div`, `img`, `input`, `form`, `ol`, `ul`, `hr`, `script` with tab stops.
- **Smart tagging** – auto-closes tags, renames the closing tag with the opening one, and wraps existing text for `<b>`, `<strong>`, `<s>`, `<i>`, `<u>`.
- **Templates** – `@` + Enter in HTML inserts a page skeleton; `#` + Enter in CSS inserts a base stylesheet.
- **HTML → CSS sync** – appends missing `#id{}` and `.class{}` rules to the linked stylesheet (or `styl.css` / `style.css`) and reports ids and classes no longer used in HTML.
- **DOM scaffolding** – on save, generates `function Handler(){ let id = document.getElementById("id").value; }` from `<input>` elements above an inline `<script>`.
- **AI refactoring** – select code, press `Ctrl+Shift+Alt+R`, type `@instruction`, then choose **Apply** or **Dismiss**.
- **Inline helper** – optional AI inline suggestions (`AUTO` or `MANUAL`).

## Settings

| Setting | Default | Description |
|---|---|---|
| `workflowOptimizer.enable` | `true` | Enable Workflow Optimizer |
| `workflowOptimizer.aiProvider` | `gemini-3.5-flash` | `gemini-3.5-flash`, `groq`, `copilot`, `local` |
| `workflowOptimizer.apiKey` | `""` | Provider API key (not needed for `copilot`; optional for `local`) |
| `workflowOptimizer.enableInlineHelper` | `true` | Enable inline helper |
| `workflowOptimizer.inlineTriggerMode` | `AUTO` | `AUTO` or `MANUAL` |
| `workflowOptimizer.inlineDelayMs` | `700` | Inline helper delay in ms |
| `workflowOptimizer.endpoint` | `""` | Advanced: custom endpoint URL |
| `workflowOptimizer.model` | `""` | Advanced: custom model id |

The extension sets `html.autoClosingTags` to `false` by default to avoid duplicate closing tags.
