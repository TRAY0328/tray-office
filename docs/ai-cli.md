# AI bridge

TRAY Office is built so that an AI assistant can produce and revise real documents without
a plugin API. The AI edits files; the app watches the folder and updates the screen.

There are three ways to connect, and they can be mixed:

1. **Edit the files directly.** Any tool that can write a file (Claude Code, Codex, Gemini
   CLI, a script) can create `.tp.html`, `.kg.html`, `.cs.html` and `.cut.html`. The editor
   reloads on change.
2. **Call the CLI.** `tray-point` wraps every operation, validates before writing and keeps
   backups.
3. **Use MCP.** The same operations are exposed as MCP tools, so the AI calls them as tools
   instead of composing shell commands.

A working folder carries `CLAUDE.md` and `AGENTS.md` (created from
`workspace-template/`) that explain this order to the AI: read the schema, write, validate,
screenshot, export.

---

## CLI

```bash
tray-point serve [--port 8765] [--open]     # open the app (127.0.0.1)
tray-point list | new <name> | outline <name> | cat <name> | write <name> [--file f]
tray-point slide add|set|rm|mv|dup <name> … | theme <name> <theme>
tray-point validate <name> | check <name> | shot <name> [--slide N|--all] [--out f.png]
tray-point export <name> --format html|pdf|png [--out path]
tray-point undo <name> | history <name>

tray-point doc new <name> --template report|official|paper|resume|plan|letter
tray-point doc list|cat|write|outline|blocks <name>
tray-point doc block add|set|rm|mv <name> [--at N] (--file f | stdin)
tray-point doc vars <name> --set org="TRAY Studio"
tray-point doc validate|check <name>
tray-point doc shot <name> --page 2 [--out f.png]
tray-point doc export <name> --format pdf|html|docx|hwpx|md|txt [--out path]
tray-point doc schema [tag] | templates | undo <name> | history <name>

tray-point sheet new <name> --template budget|grades|inventory|survey|schedule|blank
tray-point sheet list|cat|write|outline <name>
tray-point sheet get <name> "Budget!A1:E4" [--formulas|--json]
tray-point sheet set <name> "Budget!B2:D3" --json '[[1,2],[3,4]]'
tray-point sheet row|col add|rm|mv … | sheet add|rm|rename|mv …
tray-point sheet style|format|cond|validate|chart <name> <sheet> --range A1:B2 --…
tray-point sheet calc <name> --expr "=SUM(Budget!B2:B3)"
tray-point sheet validate|check <name>
tray-point sheet import data.xlsx --as <name>
tray-point sheet export <name> --format xlsx|csv|tsv|md|html|pdf
tray-point sheet schema [tag|function] | undo <name> | history <name>

tray-point video list | new <name> [--preset shorts-9x16] | cat|write|validate|schema
tray-point video open [<name>] | delete <name> | info
```

`tray-doc` is an alias for `tray-point doc`, `tray-video` for `tray-point video`.

Language: every command prints English on an English machine and Korean on a Korean one.
`--lang en` / `--lang ko` on any command overrides the environment (`TRAY_LANG`), which
overrides the OS locale. This applies to help, results, errors and validation output, and to
the MCP server's instructions, tool descriptions and tool results. Grammar documentation
(`schema`) and document template bodies are not translated — see [`i18n.md`](i18n.md).

Rules the CLI enforces:

- `write` refuses a document that introduces new syntax errors, and keeps a backup of the
  previous version (undo history per file).
- `validate` prints line numbers and exits non-zero on errors, so an AI loop stops.
- `check` renders in headless Chrome or Edge and reports overflow, orphan headings and
  broken images, which `validate` cannot see.
- `shot` saves a PNG of the rendered page or slide, so the AI can look at its own result.

## MCP

Register the server once per workspace:

```json
{
  "mcpServers": {
    "tray-point": {
      "command": "node",
      "args": ["bin/tray-point.js", "mcp", "--root", "/path/to/workspace"]
    }
  }
}
```

Claude Code can also register it from the shell:

```bash
claude mcp add tray-point -- node /path/to/tray-office/bin/tray-point.js mcp --root /path/to/workspace
```

The app can do this for you: open **Connect AI** in any editor, press **Connect**, and it
registers the MCP server with the CLI it finds on `PATH`.

**Tool names**

- Slides: `deck_list`, `deck_schema`, `deck_new`, `deck_read`, `deck_write`,
  `deck_outline`, `deck_validate`, `deck_check_layout`, `deck_screenshot`, `deck_export`,
  `deck_suggest_theme`, `deck_undo`
- Documents: `doc_list`, `doc_schema`, `doc_new`, `doc_read`, `doc_write`, `doc_outline`,
  `doc_blocks`, `doc_block_add`, `doc_block_update`, `doc_block_remove`, `doc_block_move`,
  `doc_set_vars`, `doc_validate`, `doc_check_layout`, `doc_screenshot`, `doc_export`,
  `doc_undo`
- Spreadsheets: `sheet_list`, `sheet_schema`, `sheet_new`, `sheet_read`, `sheet_write`,
  `sheet_outline`, `sheet_get`, `sheet_set`, `sheet_insert_rows_cols`,
  `sheet_delete_rows_cols`, `sheet_add_sheet`, `sheet_rename_sheet`, `sheet_remove_sheet`,
  `sheet_format`, `sheet_calc`, `sheet_validate`, `sheet_check`, `sheet_screenshot`,
  `sheet_import`, `sheet_export`, `sheet_undo`
- Video: `video_list`, `video_schema`, `video_new`, `video_read`, `video_write`,
  `video_validate`, `video_delete`

**Recommended order**

```
doc_schema  → doc_new → doc_block_add → doc_validate → doc_check_layout → doc_screenshot → doc_export
sheet_schema→ sheet_new(template) → sheet_set → sheet_validate → sheet_check → sheet_screenshot → sheet_export
video_schema→ video_new → video_write(code) → video_validate   (preview and render: TRAY Cut CLI)
```

The sheet instructions tell the AI to write formulas instead of hard-coded values, and the
video instructions tell it not to touch `raw/`.

## HTTP API

The local server exposes the same operations, which is convenient from another process:

```
/api/decks /api/deck /api/new /api/write /api/validate /api/check /api/shot /api/export
/api/doc/{list,read,write,new,assets,outline,blocks,validate,schema,block/*,vars,undo,history,export,check,shot}
/api/sheet/{list,read,write,new,outline,get,set,rows,cols,sheet,tag,calc,validate,check,undo,history,export,shot,schema}
/api/cut/{list,read,write,new,validate,schema,delete,info,start,stop,doctor}
/api/ai/{providers,diagnose,test,settings,chat}
```

Writes are JSON only, paths are resolved inside the workspace, and the server rejects
requests whose `Host` or `Origin` is not loopback.

### /api/ai — the chat's model connections

```
GET  /api/ai/providers           provider list (keys masked) + CLI status
GET  /api/ai/diagnose            every provider with ready / needs-key / offline
POST /api/ai/test                {id, key?, base?, model?} → {ok, models, latency, error, hint}
POST /api/ai/settings            {id, key?, base?, model?, default?} → saved, masked
POST /api/ai/chat                {message, kind?, name?, provider?} or {cli:"cli"}
```

Providers: `ollama` and `lmstudio` (free, local), `openai`, `anthropic`, `gemini`,
`custom` (any OpenAI-compatible `base`). Keys live in `<workspace>/.tray/ai.json` with mode
600 and are never returned — only `hasKey` and a mask. `/api/ai/chat` falls back from the
official CLI to any ready provider, and answers `{ok:false, needsSetup:true}` with a guide
message when nothing is connected.

## In-app chat

The panel in the bottom right corner (Ctrl+J) talks to **any connected model**: a free local
AI (Ollama · LM Studio), an API key (OpenAI · Anthropic · Gemini), an OpenAI-compatible
server, or an official CLI. Ask in plain language ("make slide 3 hit harder", "halve the
budget sheet's share column"); the model edits the file, the app reloads and the change
appears immediately.

The **AI setup guide** (panel button, `?ai=1`, or File → AI setup guide) tests each provider
in one click. If nothing is connected the chat opens a guide card with the two ways to get
started instead of failing, and the reply still lands as a normal message.
