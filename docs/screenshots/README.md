# Screenshot harness

This directory is the build source for the demo screenshots, not the screenshot output.

- `harness.html` imports `../../page.mjs` and `../../style.css`, mounts the board with a fully synthetic snapshot (including a group chat with members and a delegated child), and loads `assets.json` (bundled harness icons and role avatar as data URLs).
- `capture.mjs` loads the harness over local HTTP, launches Playwright (Chromium; set `CHROME_PATH` to use a specific browser binary), and writes PNGs to the parent `docs/` directory. Set `PB_SCREENSHOT_BASE` to override the default `http://127.0.0.1:8765/docs/screenshots/harness.html`.
- `assets.json` contains no local session data; all titles and paths in the demo are fake.

Run from the extension directory:

```bash
python3 -m http.server 8765 &
CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  node docs/screenshots/capture.mjs
```

Outputs:

- `docs/page.png`
- `docs/view-options.png`
- `docs/project-panel.png` (not declared in manifest screenshots; manifest is capped at 4)
- `docs/list-view.png`
- `docs/page-dark.png`
