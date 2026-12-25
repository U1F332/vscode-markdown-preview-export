# Change Log

All notable changes to the "markdown-preview-export" extension will be documented in this file.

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