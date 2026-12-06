# Contributing

Thanks for taking a look. TRAY Office is a small project, so a short conversation before
a large change saves work.

## Before you start

- Open an issue that describes the bug or the change you want to make.
- For a bug, include the version (`package.json`), the platform, the format involved
  (`.tp.html`, `.kg.html`, `.cs.html`, `.cut.html`) and, if you can, the smallest snippet
  that reproduces it.

## Development

```bash
git clone https://github.com/TRAY0328/tray-office.git
cd tray-office
npm install          # only electron and electron-builder (dev dependencies)
node bin/tray-point.js serve --open
```

The runtime has no npm dependencies. Everything under `engine/`, `server/` and `bin/`
uses Node built-ins only, and the UI is plain DOM code with no bundler step. Keep it
that way.

## Tests

```bash
node test/run-node.js        # engine, CLI, API, exporters
node test/run-browser.js     # browser flows (needs Playwright + Chrome/Edge)
node test/run-i18n.js        # language switching and untranslated strings
```

`test/run-browser.js` and `test/run-i18n.js` expect Playwright to be available. If it is
installed globally, run them with `NODE_PATH=$(npm root -g)`.

## Style

- Two spaces, LF, UTF-8, no trailing whitespace (`.editorconfig` handles this).
- Match the existing module style: one feature per file, a factory at the end, no classes
  across files.
- UI strings are written in Korean in the source and translated through
  `ui/i18n/en.json`. Add the English string to the dictionary when you add a UI string
  (see `docs/i18n.md`).
- Commit messages in English, imperative mood.

## Pull requests

- One topic per pull request.
- Say what you tested and on which platform.
- Do not change `third_party/tray-cut/` by hand. It is a vendored copy; see
  `third_party/tray-cut/VENDORED.md`.
