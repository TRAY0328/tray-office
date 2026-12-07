# TRAY Office

**A dependency-free document suite: slides, documents, spreadsheets and video, written as plain text code, with an AI-CLI bridge.**

<p>
  <a href="https://github.com/TRAY0328/tray-office/releases"><img alt="Release" src="https://img.shields.io/github/v/release/TRAY0328/tray-office?color=4f46e5"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-4f46e5"></a>
  <a href="https://github.com/TRAY0328/tray-office/actions/workflows/build-win.yml"><img alt="build-win" src="https://github.com/TRAY0328/tray-office/actions/workflows/build-win.yml/badge.svg"></a>
  <img alt="Windows" src="https://img.shields.io/badge/platform-Windows%2010%2F11-4f46e5">
  <img alt="Node" src="https://img.shields.io/badge/Node-18%2B-4f46e5">
</p>

<p>
  <a href="docs/screenshots/en-slides.png"><img src="docs/screenshots/en-slides.png" alt="TRAY Office slide editor: source code on the left, live slide on the right"></a>
</p>

TRAY Office is a desktop office suite where the document **is** the source file. A deck, a
report, a budget and a video edit are all text in an HTML-like syntax, so an AI assistant
can write, review and check them, while you read the result on a real page, a real slide or
a real timeline. Nothing is compiled, nothing is bundled, and the runtime has **zero npm
dependencies**: Node built-ins and the DOM only, offline by default.

- **CodePoint (slides)**: `.tp.html`, with presenter view, notes, timer, pen, laser, charts, diagrams and interaction blocks.
- **Cogle (documents)**: `.kg.html`, A4 pagination with contents, footnotes, cross references, Korean or decimal numbering.
- **Cosel (spreadsheets)**: `.cs.html`, an AST formula engine with 123 functions and incremental recalculation.
- **TRAY Cut (video)**: `.cut.html`, an edit decision list that ffmpeg renders, with timeline, captions, loudness and grading.

## Four formats, one app

| | Extension | You write | You get |
|---|---|---|---|
| **CodePoint** | `.tp.html` | slides, transitions, charts, diagrams | presentation, presenter view, single-file HTML, PDF |
| **Cogle** | `.kg.html` | sections, tables, figures, footnotes | A4 pages, PDF, DOCX, HWPX, Markdown, text |
| **Cosel** | `.cs.html` | cells, formulas, formats, rules | calculated grid, XLSX, CSV, TSV, PDF |
| **TRAY Cut** | `.cut.html` | tracks, clips, titles, effects | preview, review, ffmpeg render |

<p>
  <img src="docs/screenshots/en-presenter.png" alt="Presenter view with current slide, next slide, notes and timer" width="49%">
  <img src="docs/screenshots/en-document.png" alt="Document editor with code on the left and an A4 page on the right" width="49%">
  <img src="docs/screenshots/en-sheet.png" alt="Spreadsheet editor with a formula bar and a calculated budget" width="49%">
  <img src="docs/screenshots/en-video.png" alt="Video editor with media, program monitor, timeline and inspector" width="49%">
</p>

## Why text instead of a binary document

| | Binary office files | TRAY Office |
|---|---|---|
| Review a change | open the file, hunt the difference | `git diff` on plain text |
| AI writes it | needs a plugin or an API | writes the file, the screen updates |
| Merge conflicts | usually unrecoverable | ordinary text conflict |
| Longevity | depends on the vendor | readable in any editor |
| Offline | depends on licensing | 100% local, no CDN, no telemetry |

The app is the renderer. The file is the product.

## Install

**Windows 10/11, no account needed**

- Installer: [TRAY-Office-Setup-0.3.2.exe](https://github.com/TRAY0328/tray-office/releases/download/v0.3.2/TRAY-Office-Setup-0.3.2.exe) (82.8 MB)
- Portable: [TRAY-Office-Portable-0.3.2.exe](https://github.com/TRAY0328/tray-office/releases/download/v0.3.2/TRAY-Office-Portable-0.3.2.exe) (82.6 MB)

Both builds are unsigned, so SmartScreen shows a warning on first launch: **More info**,
then **Run anyway**. The installer lets you choose the folder and creates a desktop
shortcut; the portable file needs no installation.

The 0.3.2 build covers slides, documents, spreadsheets and video, and its interface speaks
English on non-Korean systems and Korean on Korean ones. Every editor opens from an empty
workspace, each one offers templates to start from, and the chat panel's **AI setup guide**
connects a free local model (Ollama, LM Studio), an API key (OpenAI, Anthropic, Gemini) or an
OpenAI-compatible server; a first-run interactive tutorial walks through the real UI. The video
editor's **Captions** tab
transcribes a clip locally with whisper.cpp once the recognition model and the whisper binary
are installed — neither is bundled, and the tab says which one is missing. Video preview and
render need `ffmpeg` on `PATH`; see [docs/i18n.md](docs/i18n.md) for the language rules and the
[release notes](https://github.com/TRAY0328/tray-office/releases/tag/v0.3.2) for the caption
setup and what is not translated yet.

**From source**

```bash
git clone https://github.com/TRAY0328/tray-office.git
cd tray-office
npm install                                 # only electron and electron-builder (dev)
node bin/tray-point.js serve --open         # http://127.0.0.1:8765
npm run app                                 # the same UI inside Electron
npm run dist                                # build the Windows installer and portable exe
```

Video preview and render additionally need `ffmpeg` and `ffprobe` on `PATH` (a GPL build with
`libx264`, `libass` and `xfade`). Everything else runs without them.

## Quick start

Open the app, pick a card on the start screen, or ask the AI to make one:

```
1. start screen -> Slides (.tp) -> ＋ -> name -> Create
2. ask AI in the chat panel: "make a six-slide deck about our Q4 numbers"
3. the AI writes the deck code, the preview follows on every save
4. press Present, or Export -> Single HTML file (works offline)
```

Three sample documents live in [`workspace-template/`](workspace-template):
`welcome-en.tp.html`, `sample-report-en.kg.html`, `sample-budget-en.cs.html`, plus their
Korean equivalents (`demo.tp.html`, `sample-report.kg.html`, `sample-sheet.cs.html`).
`workspace-template/CLAUDE.md` and `AGENTS.md` are the instructions the AI reads first in a
folder.

## The syntax in thirty seconds

**Slides**

```html
<deck theme="tray-white" transition="fade" numbers="true">
  <slide layout="title">
    <h1 anim="up">Quarterly review</h1>
    <p class="sub">Q4 2026</p>
    <notes>Two sentences to open with.</notes>
  </slide>
  <slide>
    <h2>Ship weekly</h2>
    <grid cols="3"><stat value="48" label="releases" count="true"/></grid>
  </slide>
</deck>
```

**Documents**

```html
<doc title="Field report" lang="en" doctype="report" numbering="decimal" mode="page">
  <toc depth="3"/>
  <section>
    <h1>Findings</h1>
    <p>Drafting time fell by 47%<fn>Internal measurement.</fn>, see <xref to="t1"/>.</p>
    <table id="t1" caption="Drafting time"><tbody><tr><td>Report</td><td>-47%</td></tr></tbody></table>
  </section>
</doc>
```

**Spreadsheets**

```html
<book title="Q4 budget" currency="USD">
  <sheet name="Budget" freeze="1,1">
    <grid at="A1" sep="|">
      Item | Planned | Actual | Variance
      Salaries | 48000 | 47200 | =C2-B2
      Total | =SUM(B2:B2) | =SUM(C2:C2) | =C3-B3
    </grid>
    <cond range="D2:D2" rule="lt" value="0" bg="danger-soft"/>
  </sheet>
</book>
```

[`docs/formats.md`](docs/formats.md) has the full grammar for all four formats, including
the video timeline, charts, diagrams, variables, tracked changes and cross-format embeds.

## AI bridge

Three routes, all optional, all local:

```
  AI (Claude Code · Codex · Gemini CLI)
        |
        +-- edits the .html source directly  ----------+
        +-- tray-point CLI (validate, shot, export) ---+
        +-- MCP tools (deck_*, doc_*, sheet_*, video_*) +
                                                        |
                                          workspace folder
                                                        |
                                          TRAY Office renderer
                                                        |
                                            slide / page / grid / video
```

- **Direct edit**: the editor watches the folder and reloads the moment the file changes.
- **CLI**: `tray-point` validates before writing, keeps undo history, renders screenshots so the AI can look at its own layout.
- **MCP**: `tray-point mcp --root <folder>` exposes the same operations as tools. The app registers it with one click (**Connect AI**).

```bash
claude mcp add tray-point -- node /path/to/tray-office/bin/tray-point.js mcp --root /path/to/workspace
```

The panel in the corner (Ctrl+J) chats with **any connected AI**: a free local model
(Ollama · LM Studio), an API key (OpenAI · Anthropic · Gemini), an OpenAI-compatible server,
or an official CLI. The **AI setup guide** (button in the panel, `?ai=1`, or the File menu)
shows every provider with a one-click **Test connection**, saves keys to `.tray/ai.json` in
the workspace (mode 600, never echoed back), and registers the CLI's MCP in the same place.
If nothing is connected the chat still opens and walks you to the guide instead of failing.

The first launch also shows an **interactive tutorial** that spotlights the real UI step by
step (CodePoint, Cogle, Cosel, TRAY Cut, AI chat), with skip / replay and Korean and English
text. The **?** button at the bottom left reopens it, and every editor has its own **?**.

[`docs/ai-cli.md`](docs/ai-cli.md) lists every command, tool and HTTP endpoint.

## Languages

The interface is available in **English** and **한국어**. It follows the operating system on
first launch and can be switched from the gear button (**Settings → Language**); the choice
is remembered. Documents keep their own language: `lang="en"` gives *Contents*, *Figure 1*,
*References*, `lang="ko"` gives 목차, 그림 1, 참고문헌.

The terminal and the MCP server follow the same rule: `tray-point` prints English on an
English machine and Korean on a Korean one, and `--lang en|ko` (or `TRAY_LANG`) overrides it.

<p>
  <img src="docs/screenshots/en-home.png" alt="Start screen in English" width="49%">
  <img src="docs/screenshots/ko-home.png" alt="Start screen in Korean" width="49%">
</p>

[`docs/i18n.md`](docs/i18n.md) explains the dictionary format, how to add a string and how
the untranslated-string scan works.

## Architecture

```
bin/tray-point.js          CLI (serve, validate, check, shot, export, mcp)
  |
server/server.js           loopback HTTP server, file watching (SSE), API
  |-- ops.js               slides
  |-- doc-ops.js           documents            engine/doc-*.js  parse, paginate, render
  |-- sheet-ops.js         spreadsheets         engine/formula/  tokenizer, parser, evaluator, dep graph
  |-- cut-ops.js           video projects       engine/sheet-*.js grid, model, render
  |-- cut-bridge.js        child process + /cut/ reverse proxy
  |-- mcp.js               MCP tools
  |-- export-*.js          PDF, DOCX, HWPX, XLSX, CSV, HTML, Markdown
  |
engine/                    browser UI (no framework, no build step)
  |-- app.js               slide editor, presenter view, presentation
  |-- doc-app.js           document editor
  |-- sheet-app.js         spreadsheet editor
  |-- cut-app.js           video screen (embeds TRAY Cut in an iframe)
  |-- chat.js              AI chat panel
  |-- i18n.js              language resolution and DOM localizer
  |
third_party/tray-cut/      vendored TRAY Cut editor (unmodified)
electron/main.js           Windows shell around the same local server
```

Every request is checked: loopback `Host` only, JSON-only writes, path resolution inside the
workspace, same-origin proxy for the embedded editor. See [`SECURITY.md`](SECURITY.md).

## Performance

Measured on the bundled benchmark, Node 22 on Linux, Chromium headless:

| Case | Result |
|---|---|
| 100,000 cells with 19,998 formulas: model build + calculate | 107 ms + 1.18 s |
| first render of that sheet | 76 ms |
| scroll render, per frame | 4.9 ms max, 396 DOM cells |
| 1,000-cell dependency chain, one edit | 999 cells recalculated, nothing else |
| A4 document, 30 pages | pagination stays under a second, no overflow |

The details and the method are in [`PERFORMANCE.md`](PERFORMANCE.md).

## Roadmap

- **0.3** (released): video editor in the app, English interface, language switch, currency codes in sheets.
- **0.3.1** (released): captions in the video editor (local whisper.cpp), refreshed TRAY Cut copy.
- **0.3.2** (released): empty-workspace access fixed, template pickers, AI setup guide, interactive tutorial.
- **0.4**: section-level orientation, `.docx` math as OMML, sheet charts in XLSX, spreadsheet pivots.
- **0.5**: real-time collaboration over the local server, shared workspaces, mobile viewer.
- Later: plugin-free template gallery, PDF import, a signed installer.

## Known limitations

- The installer is unsigned, so SmartScreen warns; an EV certificate is not set up yet.
- HWPX and DOCX are validated structurally. Opening them in Hangul or Word is a manual step for every release; a font or margin difference can move a page break.
- Charts and diagrams are embedded as PNG in DOCX and HWPX (headless Chrome or Edge is required); math is written as TeX text, not OMML.
- Spreadsheet formulas are not 100% Excel compatible: no pivot tables, no macro, the 1900 leap-year bug is not reproduced.
- Video preview and render depend on ffmpeg; a minimal build without libx264 fails. The vendored TRAY Cut snapshot is 0.1.0 and is refreshed separately; its speech-to-text needs a whisper binary and a model that are not shipped.
- Fonts are not bundled; the system font stack (Pretendard → Noto Sans CJK → Malgun Gothic) is used.
- Windows is the packaged target. macOS and Linux run from source; no installer is produced.

## Contributing

Issues and pull requests are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) first, run
`node test/run-node.js`, `node test/run-browser.js` and `node test/run-i18n.js`, and report
security problems privately through [`SECURITY.md`](SECURITY.md).

## License

MIT. See [`LICENSE`](LICENSE).

한국어 문서는 [`README.ko.md`](README.ko.md)에 있습니다.
