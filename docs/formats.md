# Formats

TRAY Office stores everything as UTF-8 text in an HTML-like syntax. Four file types share
one parser family, one theme system and one screenshot/render pipeline:

| Kind | Extension | Product | Purpose |
|---|---|---|---|
| Slides | `.tp.html` | CodePoint (TRAY Point) | presentation decks |
| Document | `.kg.html` | Cogle (TRAY Doc) | A4 pages, reports, papers |
| Spreadsheet | `.cs.html` | Cosel (TRAY Sheet) | calculated tables |
| Video | `.cut.html` | TRAY Cut | edit decisions for ffmpeg |

The syntax is language independent: tag and attribute names are always English. Only the
text you write inside them is in your language, and the document language is declared with
`lang` so generated parts (contents, figure numbers, cover labels) follow it.

Everything below can be validated without opening the app:

```bash
node bin/tray-point.js validate <name>          # .tp.html
node bin/tray-point.js doc validate <name>      # .kg.html
node bin/tray-point.js sheet validate <name>    # .cs.html
node bin/tray-point.js video validate <name>    # .cut.html
```

`validate` exits with 0 when there are no errors and 2 when there are, and prints the line
number of every problem. The complete machine-readable reference for each format is
available with `schema` (`tray-point schema`, `doc schema`, `sheet schema`,
`video schema`) and the same commands are exposed to AI clients over MCP.

---

## Slides: `.tp.html`

```html
<deck theme="tray-white" title="Quarterly review" author="TRAY"
      transition="fade" numbers="true" progress="true" duration="10">

  <slide layout="title">
    <particles type="network" count="60"/>
    <badge anim="down">Q4 2026</badge>
    <h1 anim="up">Quarterly review</h1>
    <p class="sub" anim="up" delay="250">What shipped and what comes next</p>
    <notes>Say hello, then move to the numbers.</notes>
  </slide>

  <slide>
    <h2>Why we ship weekly</h2>
    <grid cols="3" gap="40" animate="stagger">
      <box variant="glass"><stat value="48" unit="" label="releases" count="true"/></box>
      <box variant="glass"><stat value="12" unit="%" label="faster reviews" count="true"/></box>
      <box variant="glass"><stat value="3" unit="" label="teams" count="true"/></box>
    </grid>
  </slide>
</deck>
```

**Deck attributes**: `title`, `author`, `theme`, `transition` (`fade`, `slide`, `zoom`,
`cube`, `flip`, `rise`, `none`), `numbers`, `progress`, `footer`, `duration` (minutes,
used by the presenter timer), `lang`, `ratio` (`16:9`, `4:3`, `16:10`).

**Slide attributes**: `layout` (`title`, `content`, `two-col`, `center`, `image`, ...),
`theme` (per-slide theme), `transition` (per-slide override), `background`.

**Common elements**

| Element | Notes |
|---|---|
| `<h1>`, `<h2>`, `<h3>` | headings |
| `<p class="lead">`, `<p class="sub">`, `<p class="small">` | text variants |
| `<ul animate="steps">` | bullet list; each click reveals one item |
| `<grid cols="3">`, `<row>`, `<col>`, `<box variant="glass\|outline\|pill">` | layout |
| `<stat value="32" unit="%" label="…" count="true"/>` | animated number |
| `<chart type="bar\|line\|pie\|donut\|area\|scatter\|radar" labels="…" values="…">` | inline data or `src="file.cs.html"` |
| `<diagram type="flow\|org\|timeline">` | nodes and edges |
| `<math>`, `<code lang="html">`, `<table data="A,B|1,2">` | formulas, code, tables |
| `<reveal>`, `<card title="…">`, `<quiz>`, `<poll>`, `<tabs>`, `<tab title="…">` | interaction |
| `<particles type="network\|stars\|glow" count="60"/>` | background |
| `<icon name="rocket"/>`, `<badge>`, `<spacer h="20"/>` | decoration |
| `<notes>…</notes>` | presenter notes, never shown on the audience screen |

Animation attributes: `anim` (`up`, `down`, `left`, `right`, `fade`), `delay` (ms),
`animate="stagger|steps"`, `tilt="true"` for 3D cards.

The presenter screen is opened with `P` or the **Presenter view** button: current slide,
next slide, notes, a timer built from `duration`, black/white, pen, laser and slide
overview. `?view=presenter&deck=<name>` opens it directly in a separate window.

---

## Documents: `.kg.html`

```html
<doc title="Field report" author="TRAY" date="2026-12-06" lang="en"
     doctype="report" numbering="decimal" mode="page" size="A4" margin="25 20 25 20">

  <vars><v name="org">TRAY Studio</v></vars>
  <cover org="{{org}}" subtitle="A sample" author="TRAY" date="2026. 12. 06."/>
  <toc depth="3"/>
  <header align="right">{title}</header>
  <footer align="center">{page} / {pages}</footer>

  <section id="intro" break="page">
    <h1>Introduction</h1>
    <p>Text with a footnote<fn>Source: internal record.</fn> and a reference to
      <xref to="tab-1"/>.</p>
    <table id="tab-1" caption="Results" widths="40,30,30">
      <thead><tr><th>Item</th><th>Before</th><th>After</th></tr></thead>
      <tbody><tr><td>A</td><td>10</td><td>6</td></tr></tbody>
    </table>
  </section>

  <bibliography>
    <ref id="ref1" sort="Tray" year="2026">TRAY. (2026). <i>Title</i>. TRAY Studio.</ref>
  </bibliography>
</doc>
```

**Document attributes**: `title`, `subtitle`, `author`, `date`, `lang` (`en` or `ko`),
`doctype` (`report`, `official`, `paper`, `resume`, `plan`, `letter`), `numbering`
(`korean`, `decimal`, `none`), `mode` (`page` for A4 pages, `flow` for a web column),
`size` (`A4`, `Letter`, ...), `orient`, `margin` (top right bottom left, mm), `theme`,
`startpage`.

**Numbering.** `korean` produces `1. → 가. → 1) → 가) → (1) → (가)`, which is the
convention for Korean official documents. `decimal` produces `1 → 1.1 → 1.1.1`.

**Blocks**: `h1`–`h6`, `p`, `ul`, `ol`, `dl`, `table`, `figure`, `img`, `code`, `math`,
`callout`, `quote`, `chart`, `diagram`, `cover`, `toc`, `bibliography`, `keywords`,
`appendix`, `section`, `pagebreak`.

**Inline**: `b`, `i`, `u`, `s`, `mark`, `sup`, `sub`, `fn`, `xref`, `cite`, `v` (variable),
`field` (form field), `ins`/`del` (tracked changes), `badge`, `code`, `math`, `img`, `a`.

**Advanced**: `<include src="part.kg.html"/>` reuses a fragment, `<repeat data="[...]">`
repeats a block per record, `<sheet src="budget.cs.html" range="Budget!A1:E8"/>` inserts a
calculated table from a spreadsheet, `<v name="…"/>` and `{{name}}` substitute variables.

**Generated text follows `lang`.** With `lang="en"` the contents heading is *Contents*,
figure and table numbers read *Figure 1* / *Table 1*, the bibliography heading is
*References*, the cover shows *Author* and *Date*, and `keywords` prints *Keywords:*. With
`lang="ko"` the same parts are 목차, 그림 1, 표 1, 참고문헌, 작성자/날짜, 주제어:.

**Pagination** happens in the browser: paragraphs break between lines with at least two
lines kept together (widows and orphans), tables repeat their header row, code blocks break
between lines, headings stay with the following block. The exported PDF has the same page
count as the editor, and the export warns when a font substitution changes it.

**Exports**: PDF, single HTML file (opens offline), `.docx`, `.hwpx`, `.md`, `.txt`.
Legacy binary `.hwp` is not produced; save as `.hwpx` or PDF from Hangul.

---

## Spreadsheets: `.cs.html`

```html
<book title="Q4 budget" theme="tray-white" locale="en-US" currency="USD">
  <sheet name="Budget" freeze="1,1" zoom="100">
    <cols>A:170 B:110 C:110 D:110</cols>
    <grid at="A1" sep="|">
      Item | Planned | Actual | Variance
      Salaries | 48000 | 47200 | =C2-B2
      Software | 9600 | 10450 | =C3-B3
      Total | =SUM(B2:B3) | =SUM(C2:C3) | =C4-B4
    </grid>
    <style range="A1:D1" bold="true" bg="accent" color="#ffffff" align="center"/>
    <format range="B2:C4" type="currency" decimals="0"/>
    <cond range="D2:D3" rule="lt" value="0" bg="danger-soft" color="danger"/>
    <validate range="B2:C3" type="number" min="0" max="1000000" message="0 or more"/>
    <chart type="bar" title="Planned vs actual" data="Budget!A1:C4" at="F2" size="480 300"/>
    <note ref="D2">Negative means under budget</note>
  </sheet>
  <names><name id="cap" ref="Budget!$B$5">70000</name></names>
</book>
```

**Value rules in `<grid>`**: `1,234` or `12%` become numbers, `TRUE`/`FALSE` booleans,
`2026-12-06` a date serial, a leading `=` a formula, a leading `'` forces text, an empty
cell stays empty, anything else is text.

**Formula engine**: an AST interpreter (no `eval`, no `new Function`), 123 functions, the
eight Excel error values (`#DIV/0!`, `#N/A`, `#NAME?`, `#NULL!`, `#NUM!`, `#REF!`,
`#VALUE!`, `#CIRC!`) with human-readable explanations in the diagnostics panel. A
dependency graph recalculates only the affected cells in topological order; a circular
reference is reported with the cell it came from.

**Editing**: double click, F2 or typing edits in place and rewrites only that cell in the
source (the line count does not change). Paste is TSV compatible with Excel and Google
Sheets. The fill handle increments relative references. Inserting or deleting rows and
columns updates formulas. Undo is kept on the server (60 steps).

**Formatting**: number, percent, currency, date and custom patterns such as
`#,##0.0;[red]-#,##0.0`; conditional formats (`lt`, `gt`, `le`, `ge`, `eq`, `ne`,
`between`, `contains`); data validation with list dropdowns. `currency` accepts an ISO code
(`USD`, `EUR`, `KRW`, `JPY`, ...) and is printed with its symbol.

**Import and export**: CSV and TSV in both directions (RFC 4180, BOM and CP949 options),
Markdown tables, single HTML with the engine inlined, PDF (landscape A4 with repeating
header), and `.xlsx` in both directions (formulas as `<f>` plus cached `<v>`, merged cells,
frozen panes, conditional formats, validation, defined names). Charts are not written into
`.xlsx`; only their data cells are.

**Cross-format**: `<sheet src="…"/>` inside a document inserts the calculated range, and
`<chart src="…"/>` inside a slide draws a chart from sheet data.

---

## Video: `.cut.html`

```html
<cut title="Autumn vlog" size="1920x1080" fps="30" preset="youtube-1080p" lang="en">
  <media id="main" src="raw/autumn.mp4"/>
  <timeline>
    <track id="V1" type="video">
      <clip src="main" in="0" out="5.5"/>
      <clip src="main" say="intro" to-say="let us start"/>
    </track>
    <track id="T1" type="overlay">
      <title at="0.3" dur="2.4" style="title" anim="up">Autumn walk</title>
    </track>
    <captions from="main" style="youtube-bold"/>
  </timeline>
  <fx target="V1"><loudnorm target="-14 LUFS" peak="-1.5"/></fx>
  <output id="main" file="out/autumn.mp4" preset="youtube-1080p"/>
</cut>
```

The file is an edit decision list. Source media stay untouched in `raw/`; everything the
editor produces goes to `out/`. Cuts can be expressed by time (`in`/`out`), by transcription
(`say`/`to-say`) or by analysis (`auto="silence:0.6 filler:ko"`).

**Project attributes**: `title`, `size`, `fps`, `preset`, `lang`. **Tracks**: `video`,
`overlay`, `audio`, `caption`. **Render presets**: `youtube-1080p`, `youtube-4k`,
`shorts-9x16`, `draft`, plus archive and web variants in the Output tab.

ffmpeg and ffprobe are required for preview and final render. Point the app at them with
`PATH`, the `TRAY_CUT_FFMPEG` environment variable, or a copy in
`third_party/tray-cut/vendor/`. A GPL build with libx264, libass and xfade is recommended;
minimal builds such as the imageio one cannot render.

Rendering is available from the editor (**Render preview**) and from the CLI:

```bash
node third_party/tray-cut/bin/tray-cut.js --dir "<workspace>" preview "Autumn vlog"
node third_party/tray-cut/bin/tray-cut.js --dir "<workspace>" render  "Autumn vlog"
```

TRAY Cut is vendored at `third_party/tray-cut/` and is not modified by TRAY Office; see
`third_party/tray-cut/VENDORED.md` for the snapshot version and how to refresh it.

---

## Themes

Four built-in themes (`tray-white`, `tray-dark`, `tray-ocean`, `tray-sunset`) work across
all formats. A document or deck can define its own theme:

```html
<deck theme="brand" ...>
  <theme name="brand" bg="#0b1020" fg="#f4f6fb" accent="#38bdf8" .../>
</deck>
```

The same file can be exported as a single HTML page, which keeps the theme, the fonts
(system fonts only) and all interaction without an internet connection.
