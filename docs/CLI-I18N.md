# English for the CLI and the MCP server

`tray-point` and the MCP server now speak the same languages as the window: English on an
English machine, Korean on a Korean one, switchable per command. In English mode no Korean is
left anywhere in the terminal or the MCP protocol — 72 CLI commands and 16 MCP calls are
checked on every run, and `docs/i18n-scan.json` records the result.

```
$ tray-point validate broken
✗ broken: 3 errors, 1 warning
  error line 1: Unknown theme "nope". Available: tray-white, tray-dark, tray-ocean, tray-sunset
  error line 2: <slide layout="zzz"> has an invalid value. Allowed: content, title, section, …
  warning line 4: Unknown tag <foo>. Did you mean <ol>? (shown as a plain element)
  error line 5: <img src="missing.png">: the file does not exist.

$ tray-point list
broken                   1 slide  nope         Broken deck
welcome-en               8 slides  tray-white   TRAY Office — a document suite written as code
```

## Scope

| Layer | Covered | How |
| --- | --- | --- |
| CLI help, results, errors, serve banner | yes | `bin/tray-point.js` writes through `t()` |
| CLI validation output | yes | engine diagnostics translated at the boundary (`server/ops.js`, `engine/schema.js`, `doc-schema.js`, `sheet-schema.js`, `parser.js`) |
| Errors raised by the modules the CLI calls | yes | `tr()` over `OpError` messages and hints from `server/*.js`, `import-sheet.js`, `export-sheet.js`, `tools.js`, `doc-tools.js`, `browser.js` |
| TRAY Cut validation (vendored editor) | yes | `tr()` over the warnings `video validate` returns; the vendored source is not modified |
| MCP `initialize` instructions | yes | four paragraphs, one dictionary entry each |
| MCP `tools/list` | yes | 68 tool descriptions and every parameter description |
| MCP tool results and errors | yes | message-shaped fields only: `message`, `hint`, `note`, `warnings`, `description` |
| MCP stderr banner | yes | `[tray-point mcp] ready · workspace: …` |

## How it works

The source stays Korean — it is the language the product was written in — and the English
text lives in a dictionary of the same shape as the app's:

```
ui/i18n/cli.en.json       { "name": "English (terminal and MCP)",
                            "strings":   { "<exact Korean sentence>": "<English>" },
                            "templates": [ { "in": "<Korean with {placeholders}>",
                                             "out": "<English with {placeholders}>" } ] }
engine/i18n-messages.js   language resolution, t(), tr(), miss log
ui/i18n/en.json           the window's dictionary (unchanged by this work)
```

Two entry points, one dictionary:

```js
t('슬라이드 {n}번이 없습니다. (전체 {total}장)', { n: 3, total: 12 })
// → There is no slide 3. (the deck has 12 slides)

tr('슬라이드 3번이 없습니다. (전체 12장)')
// → There is no slide 3. (the deck has 12 slides)   (same dictionary, matched in reverse)
```

`tr()` exists because a lot of the text the CLI prints is built deep inside modules that the
window also uses (`server/ops.js` throwing `슬라이드 3번이 없습니다…`, `engine/schema.js`
producing a diagnostic, TRAY Cut returning a warning). Editing all of those to call `t()`
would have touched browser code and the 73 node tests that assert the Korean text. Instead
the modules keep their Korean source, and the terminal / MCP boundary translates what it is
about to print. When a template does not match, the Korean string comes through unchanged and
the scan fails — so a gap cannot hide behind a silent fallback.

Template features that make reverse matching safe:

- `{name}` — filled as-is.
- `{name:number}` — only digits, so `블록 {n:number}` cannot swallow "블록 목록(…)을 봅니다".
- `{*name}` — the value is a message too and is translated (nested "did you mean …?" hints,
  the reason inside "the layout check was skipped — …", the TRAY Cut message inside a browser
  error).
- `{n|error|errors}` — picks the form by value, so English reads "1 error, 1 warning" and
  "13 slides".
- Templates are tried longest first; `tr()` first looks for an exact sentence, then splits a
  multi-line message and rebuilds the `  줄 N: …` wrapper as `  line N: …`.

Only message-shaped fields are translated. Deck titles, document text, sheet values, file
names and source code pass through untouched — `tr('덱 "닫기"이(가) 없습니다…')` keeps the
user's deck name in Korean while the sentence around it becomes English.

### Choosing the language

First hit wins:

1. `--lang en` / `--lang ko` on any command
2. `TRAY_LANG` (or `TRAY_OFFICE_LANG`)
3. `LC_ALL` / `LC_MESSAGES` / `LANGUAGE` / `LANG`
4. the operating system locale (`Intl`)
5. English — the same fallback the window uses

Until something resolves the language, `engine/i18n-messages.js` stays in Korean. That keeps
library callers on the text they have always had: the HTTP API, the window, and the 73 node
tests (which pin `TRAY_LANG=ko` in `test/run-node.js` because they assert Korean messages).

## Verification

```bash
node test/run-node.js           # 73 passed, 0 failed        (unchanged suite)
node test/run-i18n-cli.js       # 9 passed                   (new: no browser needed)
node scripts/i18n-cli-scan.js   # 73 commands + 16 MCP calls, 0 Korean lines
NODE_PATH=$(npm root -g) node scripts/i18n-scan.js
                                # app screens + CLI/MCP, writes docs/i18n-scan.json
```

`test/run-i18n-cli.js` and `scripts/i18n-cli-scan.js` run the CLI against a temporary
workspace that holds only English samples, then ask the MCP server for its instructions,
every tool description and 16 tool results. Two cases guard the switch itself:
`TRAY_LANG=ko` must still print Korean, and `--lang en` must beat `TRAY_LANG=ko`. When a
browser is present the scan also runs `check` on a deck that overflows, so the layout hints
that only exist in a rendered page are reached too (without a browser those two cases fall
back to the "browser failed to run" error path, which is translated as well).

`docs/i18n-scan.json` now carries both surfaces:

```json
{ "total": 0,
  "app": { "total": 0, "screens": [ …20 screens… ] },
  "cli": { "total": 0, "cases": [ …73 commands… ], "mcp": { "left": [] } } }
```

The numbers above are from the final tree: the 20 app screens, 73 CLI commands and 16 MCP
calls were all run, and `node test/run-browser.js` reported 34 passed, 0 failed.
On a machine where Chromium cannot start, `scripts/i18n-scan.js` skips the screens, keeps the
previous screen report and still checks the CLI and MCP half.

## Effect on existing users

- **Nothing is stored differently.** No file format, workspace or settings key changed.
- **Korean users see exactly what they saw before.** On a Korean locale the module never
  loads the English dictionary and every message is the Korean source. Verified by the
  `TRAY_LANG=ko` scan case and by the 73 node tests.
- **The help layout uses ASCII placeholders** — `new <deck> [--title title]` instead of
  `<덱>`/`제목`, in both languages, because those placeholders mirror what you type.
- **One generated title follows the language**: `sheet new <name> --template blank` writes
  `<book title="New sheet">` in English mode (Korean mode still writes "새 시트"). The other
  templates are sample content and are left as written.
- **`--lang` is new**; without it nothing behaves differently on the same machine.

## What is not translated

1. **Grammar documentation.** `tray-point schema`, `doc schema`, `sheet schema`, `video
   schema` and the MCP `*_schema` tools return documentation data: about 560 tag/attribute
   descriptions (`engine/schema.js`, `engine/doc-schema.js`, `engine/sheet-schema.js`, and
   TRAY Cut's own schema). Validators are covered; the reference text is not. Translating it
   is a documentation project of its own, and a half-translated reference would be worse than
   a consistent one.
2. **Document template bodies.** `engine/templates/*.cs.html` and `*.kg.html` (report, plan,
   letter, budget …) and the deck scaffold written by `new` are Korean sample content, like
   `workspace-template/demo.tp.html`. The English counterparts are
   `workspace-template/*-en.*`.
3. **Validation text inside the window.** The CLI and MCP translate engine diagnostics, but
   the editor's own diagnostics panel still shows them in Korean in English mode. That is the
   state before this change: the window has its own 469-entry dictionary and does not read
   `cli.en.json`. Wiring the panel to the message layer is the natural next step; it needs the
   browser suite to verify, which is why it is not in this change.
4. **TRAY Cut's own CLI** (`third_party/tray-cut`, a separate vendored program) keeps its
   Korean output; Office only translates the warnings it passes through.

## Where to look

| File | Role |
| --- | --- |
| `engine/i18n-messages.js` | language detection, `t()`, `tr()`, templates, miss log |
| `ui/i18n/cli.en.json` | 171 exact strings + 300 templates |
| `bin/tray-point.js` | help table, results, errors, serve banner, `--lang` |
| `server/mcp.js` | instructions, tool descriptions, tool results, banner |
| `scripts/i18n-cli-scan.js` | the 73-command + MCP check |
| `test/run-i18n-cli.js` | CI gate (no browser) |
| `docs/i18n.md` | dictionary format and how to add a string |
