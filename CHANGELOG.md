# Change Log

All notable changes to the "markdown-preview-export" extension will be documented in this file.

## [Unreleased]

- Exported HTML now matches the built-in preview's styling. VS Code's webview shell is what normally supplies the base stylesheet (`@layer vscode-default`) and the `--vscode-*` custom properties, so the export now injects both: `<style id="_defaultStyles">` with the same base rules, `<style id="vscode-theme-colors">` with every variable the preview stylesheets read, and `<style id="markdown-preview-export-styles">` for the document background.
- Theme colors are resolved from the active color theme contribution, following `include` chains, layered on top of the same per-kind defaults VS Code uses for colors a theme leaves undefined.
- Theme polarity is derived from the theme contribution's `uiTheme` (`vs`/`vs-dark`/`hc-black`/`hc-light`) instead of `window.activeColorTheme`, which lags behind after a theme switch or when no window is focused. Legacy theme ids such as `Default Dark Modern` or `VS Code Dark` are mapped to their current names, and high contrast light keeps the legacy `vscode-high-contrast` body class.
- Paths that are already native to the machine are no longer forced through the remote asset inlining path: a local (non-remote) macOS or Linux window keeps plain `file://` stylesheet links instead of embedding the stylesheets.

## [0.0.7]

- Mermaid diagrams now render in exported HTML. The export inlines a self-contained classic Mermaid script (built from the same Mermaid version as the built-in preview) because browsers refuse to load the preview's ES module graph from a `file://` page. Diagrams follow the `markdown-mermaid` settings (`lightModeTheme`, `darkModeTheme`, `maxTextSize`) and fall back to the built-in `default`/`dark` theme when the webview-only `vscode` theme is configured.
- `markdown.cancelPreviewExport` is registered once per activation instead of once per export, so exporting twice no longer fails with `command 'markdown.cancelPreviewExport' already exists`.
- Starting a new export while another one is running now cancels the previous export and waits for it to finish before taking over the status bar, and every exit path (success, cancel, error) releases the shared state. `deactivate` also cancels a pending export.
- Cancelling an export no longer depends on the Markdown renderer observing the cancellation token: the command finishes as soon as you cancel, so a stuck export can always be replaced by a new one.

## [0.0.6]

- Save exports beside the Markdown source by default.
- Resolve built-in VS Code preview assets through the running installation (`vscode.env.appRoot`) or the mounted Windows installation when the Markdown file lives in WSL.
- Inline preview stylesheets (and their fonts as data URIs) when the VS Code installation behind a `vscode-remote://` or `.vscode-server` asset URL cannot be mapped to a browser-accessible path, so exported files keep their styling on Windows.

## [0.0.3]

- Fixed compatibility with current VS Code by using the public `markdown.api.render` API, with a fallback to the legacy private API for older builds.
- Added `markdownPreviewExport.embedLocalImages` setting to embed local images as data URIs in exported HTML (enabled by default).
- Added `markdownPreviewExport.outputMode` setting to control where exported files are saved: system temp folder (`temp`), next to the Markdown file (`besideMarkdown`), or prompted each time (`ask`).
- Improved post-export notification with actions to open the file in your browser, reveal it in the file explorer, or copy its saved path.

## [0.0.2]

- Bug fixes for edge cases during installation

## [0.0.1]

- Initial release: Export Markdown preview as HTML, matching VS Code theme, with quick open in browser.