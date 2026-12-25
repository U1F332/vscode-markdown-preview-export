# markdown-preview-export

Export your Markdown preview from Visual Studio Code exactly as you see it (styles, images, etc) to an HTML file. Open the result in your browser to print, save as PDF, or share.  

## Features

- **Export Markdown Preview as HTML**: Export the current Markdown preview (not just the raw Markdown) as a styled HTML file (WYSIWYG)
- **Embed Local Images**: Include local images directly in the exported HTML by default, so the file is easier to share.
- **Mermaid Diagrams**: Diagrams render in the exported file, with the renderer inlined so the HTML keeps working offline.
- **Cancel Export**: The logic is non-deterministic since it relies on other extensions or customizations you may have that alter the markdown preview.  There's a potential for problems, so you can cancel the export by clicking the status bar button.

## Usage

1. Open a Markdown file and preview it (`Ctrl+Shift+V` or `Cmd+Shift+V`).
2. Click the **Export Preview** button in the preview title bar, or run the `Markdown: Export Preview` command from the Command Palette.
3. By default, the extension saves the HTML file next to the Markdown file. Set `markdownPreviewExport.outputMode` to `temp` to use the system temporary folder, or `ask` to choose a location each time.
4. After export, use the notification actions to open the file in your browser, reveal it in your file explorer, or copy the saved file path.

![A red circled icon in the preview title bar at the top right is highlighted with a tooltip that reads Export Preview, indicating the export action.](/assets/Screenshot.png)

> **Note!**
> If you already had a markdown preview open when you install or enable this extension, you'll need to close and re-open it or open another to make the menu option visible.  From then on it should always be visible.

## Commands

- `Markdown: Export Preview` (`markdown.exportPreview`): Export the current Markdown preview as HTML.
- `Markdown: Cancel Markdown Preview Export` (`markdown.cancelPreviewExport`): Cancel an ongoing export operation.

## Requirements

No additional requirements or dependencies.

## Extension Settings

- `markdownPreviewExport.embedLocalImages`: Embed local images as data URIs in the exported HTML. Remote and existing data URI images are left unchanged. Defaults to `true`.
- `markdownPreviewExport.outputMode`: Controls how exported HTML files are saved. Use `temp` for the system temporary folder, `besideMarkdown` to save next to the current Markdown file, or `ask` to choose each export location. Defaults to `besideMarkdown`.

## Limitations

- Only exports the current preview. If the preview is not open, the command will not work.
- When `markdownPreviewExport.outputMode` is `temp`, the exported HTML is saved to your system's temp directory using the same name and will be overwritten with each export.

## WSL and remote files

When the Markdown file lives in WSL (or another remote), VS Code serves the preview styles from the remote extension host, so a naive export ends up linking to paths such as `file:///home/<user>/.vscode-server/...` that a Windows browser cannot open. The extension handles this in three steps:

1. When the VS Code window itself runs on Windows (including a `\\wsl$\` folder opened from Windows), the extension resolves assets against the running installation (`vscode.env.appRoot`).
2. When the VS Code server runs inside WSL, the Windows installation is located through its `/mnt/<drive>` mount and asset URLs are rewritten to the matching Windows paths (`file:///C:/...`).
3. If no mapping works, the referenced stylesheets are inlined into the exported HTML and their `url()` assets (for example the KaTeX fonts) are converted to data URIs, so the file stays self-contained and styled.

## Mermaid diagrams

The built-in Markdown preview renders Mermaid diagrams with an ES module graph, and browsers refuse to load ES modules from a `file://` page. When the exported document contains diagrams, the extension therefore inlines a self-contained classic Mermaid script (the same Mermaid version the built-in preview ships) plus a small bootstrap that renders every `.mermaid` block once the page loads. Nothing is downloaded at open time, so the export keeps working offline.

The renderer honors the built-in `markdown-mermaid` settings: `lightModeTheme`/`darkModeTheme` are used for the diagram theme (the webview-only `vscode` theme falls back to Mermaid's `default` or `dark` theme), and `maxTextSize` limits how large a diagram may be. No other Markdown extension is required or invoked.

## How it works

The extension hooks into the Markdown preview rendering process, captures the fully rendered HTML (including styles and theme), and writes it to a file. It primarily uses VS Code's public `markdown.api.render` API to render the document, with an automatic fallback to a legacy private API for older VS Code builds. Because the fallback path relies on VS Code internals, it could break in future releases.

## Release Notes

### 0.0.7
- Mermaid diagrams now render in exported HTML: the export inlines a self-contained classic Mermaid script (matching the Mermaid version of the built-in preview) because browsers refuse to load the preview's ES module graph from `file://`. The `markdown-mermaid` settings (`lightModeTheme`, `darkModeTheme`, `maxTextSize`) are honored.
- Fixed `command 'markdown.cancelPreviewExport' already exists` and the stuck `Another export is already in progress.` state: the cancel command is registered once per activation, a new export cancels and awaits the previous one before starting, and cancelling always releases the export slot even if the Markdown renderer ignores the cancellation token.

### 0.0.6
- Exports now save beside the Markdown source by default (`markdownPreviewExport.outputMode` defaults to `besideMarkdown`).
- Fixed preview styles for WSL and remote files: built-in preview assets are resolved through the running VS Code installation or the mounted Windows install, and stylesheets are inlined with data-URI fonts when no browser-accessible path exists.

### 0.0.3
- Fixed compatibility with current VS Code by using the public `markdown.api.render` API, with a fallback to the legacy private API for older builds.
- Added `markdownPreviewExport.embedLocalImages` setting to embed local images as data URIs in exported HTML (enabled by default).
- Added `markdownPreviewExport.outputMode` setting to control where exported files are saved: system temp folder (`temp`), next to the Markdown file (`besideMarkdown`), or prompted each time (`ask`).
- Improved post-export notification with actions to open the file in your browser, reveal it in the file explorer, or copy its saved path.

### 0.0.2
- Bug fixes for edge cases during installation

### 0.0.1
- Initial release: Export Markdown preview as HTML, matching VS Code theme, with quick open in browser.
