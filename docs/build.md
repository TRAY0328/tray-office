# Build and release

## Requirements

| Purpose | Needs |
|---|---|
| Run from source | Node 18 or newer (Node 22 tested) |
| Build the Windows app | Node 22, npm, about 400 MB free for the Electron download |
| Video preview and render | ffmpeg and ffprobe (GPL build with libx264, libass, xfade) |
| `check` and `shot` | Chrome or Edge (headless) |
| Tests in the browser | Playwright with Chromium |

The runtime itself has **no npm dependencies**. `npm install` downloads only `electron` and
`electron-builder`, which are development dependencies.

## Run from source

```bash
npm install
node bin/tray-point.js serve --open     # http://127.0.0.1:8765
npm run app                             # the same UI inside Electron
```

`serve` accepts `--port` and `--root <folder>`; without `--root` the current folder is the
workspace. A workspace is just a folder containing `.tp.html`, `.kg.html`, `.cs.html` and
`.cut.html` files. `workspace-template/` is a good starting folder:

```bash
cp -r workspace-template my-workspace
node bin/tray-point.js serve --root my-workspace --open
```

## Tests

```bash
node test/run-node.js                        # 73 tests: parser, pagination, formulas, exporters, API, proxy
node test/run-i18n-cli.js                    # 9 tests: language switch + 72 CLI commands / 16 MCP calls in English
NODE_PATH=$(npm root -g) node test/run-browser.js   # 34 tests: editor, presenter, sheet, video iframe
NODE_PATH=$(npm root -g) node test/run-i18n.js      # 6 tests: language detection, switch, untranslated scan
NODE_PATH=$(npm root -g) node scripts/i18n-scan.js  # 20 screens + CLI/MCP in English, fails on Korean text
```

The browser suites need Playwright. On a fresh machine:

```bash
npm install -D playwright
npx playwright install chromium
```

Screenshots for the README are produced by the same environment:

```bash
NODE_PATH=$(npm root -g) node scripts/screenshots.js docs/screenshots
```

Superpowers of the scripts: `TRAY_SHOT_FFMPEG` points at the ffmpeg binary used for the
video captures, and `TRAY_CUT_FFMPEG` does the same for the app.

## Package for Windows

```bash
npm run dist          # electron-builder --win nsis portable
```

Output in `dist/`:

- `TRAY-Office-Setup-<version>.exe` — NSIS installer, choose the folder, desktop shortcut
  optional.
- `TRAY-Office-Portable-<version>.exe` — single file, no install.

`asar` is disabled on purpose (`"asar": false` in `package.json`): the app reads its own
files from disk at runtime (the workspace templates, the vendored TRAY Cut editor), which
does not work from inside an asar archive.

The build is unsigned, so Windows SmartScreen shows a warning on first launch: **More
info**, then **Run anyway**.

## Continuous integration

`.github/workflows/build-win.yml` runs on `workflow_dispatch` and on tags matching `v*`:

1. checkout, Node 22
2. `npm install`
3. `npx electron-builder --win nsis portable --publish never`
4. upload `dist/*.exe` as the `tray-office-windows` artifact

The workflow does not run the test suites: they need a browser and, for the video
editor, ffmpeg, which the Windows runner does not provide in the same shape as a
developer machine. Run them locally before tagging (see above).

The workflow does not publish a release. To ship:

```bash
git tag v0.3.0
git push origin v0.3.0
gh run watch                       # wait for build-win
gh run download --name tray-office-windows --dir dist-out
gh release create v0.3.0 dist-out/*.exe --title "TRAY Office v0.3.0" --notes-file RELEASE.md
```

## Release notes

Keep release notes in English, short and factual: what changed, what is fixed, what still
does not work. Mention the ffmpeg requirement whenever the video editor changed.

## Versioning

`package.json` `version` is the single source of truth. The installer name, the app About
dialog and the release tag all follow it (`v` + version). While the app is pre-1.0, a minor
bump means new user-visible capability and a patch bump means fixes only.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `ffmpeg not found` pill in the video screen | ffmpeg is not on `PATH`; set `TRAY_CUT_FFMPEG` or copy it to `third_party/tray-cut/vendor/` |
| Render fails with "unknown encoder libx264" | a minimal ffmpeg build; install a GPL build |
| `check`/`shot` fails | no Chrome or Edge found; install one or pass its path with `TRAY_BROWSER` |
| PDF page count differs from the editor | font substitution; install the document fonts or accept the warning |
| Port 8765 in use | `serve --port 8766` |
