# AGENTS.md

Instructions for AI coding agents working in this repository.

## What this project is

A VS Code extension that exports the Markdown preview to a standalone HTML file.
The whole point is **fidelity**: the exported document must look like the built-in
Markdown preview, not like a generic GitHub-flavoured Markdown page. Almost every
non-obvious rule below exists to protect that property.

## Layout

| Path | Purpose |
| --- | --- |
| `src/extension.ts` | The entire extension (~1900 lines). Commands, export pipeline, theme resolution, resource rewriting. |
| `src/test/extension.test.ts` | Mocha suite run inside a real VS Code instance by `vscode-test`. |
| `scripts/copy-mermaid.js` | Copies `mermaid.min.js` from `node_modules` into `media/`. Runs as part of `compile`. |
| `media/` | Static assets shipped with the extension (`mermaid.min.js` is generated, git-ignored). |
| `assets/` | Icons referenced by `package.json`. |
| `out/` | Compiled JS. Generated, git-ignored — never edit or commit. |
| `README.md` / `CHANGELOG.md` | User-facing docs. `CHANGELOG.md` is the source of truth for releases. |

## Commands

```bash
npm install          # once
npm run compile      # tsc -p ./ && node scripts/copy-mermaid.js
npm run lint         # eslint src
npm test             # vscode-test: launches a real VS Code, ~30s, downloads it on first run
```

`npm test` runs `pretest` (`compile` + `lint`) first. There is no fast unit-test
path: the suite needs the VS Code API, so expect a full VS Code launch per run.
Use `npm run compile` alone for a quick type check.

## Testing rules

- Tests live in `src/test/*.test.ts`, compile to `out/test/`, and are picked up by
  `.vscode-test.mjs` (`out/test/**/*.test.js`). A new file must match that pattern.
- Never commit a scratch harness. If you need a one-off scenario, put it in
  `out/test/` (git-ignored) or outside the repo, then delete it.
- Tests that render or export are slow. Set `this.timeout()` generously
  (the Mermaid export test uses 60s) instead of shortening the work.
- Export tests must call `markdown.showPreview` before `markdown.exportPreview`,
  otherwise the command fails with "No preview provider found".
- Switching `workbench.colorTheme` and exporting in the same VS Code process can
  hang. Verify each theme in its own process.
- When waiting for an export to finish, compare `mtimeMs`. Comparing file size is
  unreliable — re-exporting the same document produces identical bytes.

## Domain invariants — read before changing the export pipeline

### Styling comes from three layers

A VS Code preview page is not just `markdown.css`. The webview shell injects

1. `<style id="_defaultStyles">` — base rules wrapped in `@layer vscode-default`, and
2. a full set of `--vscode-*` custom properties resolved from the active theme.

Without both, exported pages lose code/blockquote backgrounds, the link colour and
the document background. `injectPreviewThemeStyles()` re-creates all three layers
(`_defaultStyles`, `vscode-theme-colors`, `markdown-preview-export-styles`).

- Keep the `@layer vscode-default` wrapper. It is what lets `markdown.css` override
  the base rules, exactly as it does in the real preview.
- The five `<link>` stylesheets the preview loads (`markdown.css`, `highlight.css`,
  `katex.min.css`, the math preview styles and `github/markdown.css`) are not
  enough on their own and must not be treated as the full style surface.
- `markdown.css` itself sets `font-size: 14px` and `padding: 0 26px` on `body`.
  That is native behaviour, not a bug — do not "fix" it.

### Theme polarity must come from the theme contribution

Use the `uiTheme` field of the color theme contribution (`vs`, `vs-dark`,
`hc-black`, `hc-light`), not `vscode.window.activeColorTheme.kind`. The latter lags
when there is no active window or right after a theme switch (it was observed
returning `Dark` while `Light 2026` was selected), which flips every colour.

`LEGACY_COLOR_THEME_NAMES` maps retired theme ids (`Default Dark Modern`,
`Experimental Light`, …) onto current ones. Extend that map rather than adding
conditionals.

### Theme JSON files are incomplete

Built-in themes only declare a subset of colours (`dark_plus.json` has ~42,
`hc_black.json` has 14). `THEME_COLOR_DEFAULTS` holds the per-kind registry
defaults from VS Code, and colour resolution follows the theme's `include` chain
before falling back. Do not resolve colours from the theme JSON alone.

### Resource URLs

- In a WSL/remote window the preview stylesheets live on the remote host, so their
  URLs are rewritten and inlined. `rewriteWslAssetUrls()` maps extension assets to
  Windows paths and inlines the CSS that is reachable.
- Paths already native to the machine are kept as plain `file://` URLs; they are
  not forced through the remote inlining path.
- `github/markdown.css` is intentionally tiny — it only handles
  `#gh-light-mode-only` / `#gh-dark-mode-only` images.

### Mermaid

The bundled Mermaid script is injected as a classic inline script. It cannot be
loaded as an ES module from a `file://` page, so do not switch it to `<script type="module">`
or to a CDN URL.

## Style

- TypeScript, tabs for indentation, single quotes, semicolons.
- ESLint config is `eslint.config.mjs`; `npm run lint` must stay clean.
- Code comments and identifiers are English. Keep them that way.
- Prefer extending the existing tables and helpers (`THEME_COLOR_DEFAULTS`,
  `LEGACY_COLOR_THEME_NAMES`, `getPreviewThemeColors`) over adding new branches.

## Versioning and releases

- **Do not bump `version` in `package.json` unless explicitly asked.**
- Document changes under `## [Unreleased]` in `CHANGELOG.md`, and mirror the
  user-visible summary in the README "Release Notes" section.
- Publishing is handled by `.github/workflows/publish.yml`; never publish manually.
