import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

// You can import and use all API from the 'vscode' module
// as well as import your extension to test it
import * as vscode from 'vscode';
import {
	getBesideMarkdownOutputUri,
	getMarkdownPreviewStyleLinks,
	getPreviewAssetExtensionsRoot,
	getPreviewThemeColorDeclarations,
	getWindowsFileUrlFromWslPath,
	getWindowsOpenFileCommand,
	injectMermaidSupport,
	injectPreviewThemeStyles,
	restoreOriginalImageSources,
	rewriteImageSources,
	rewriteWslAssetUrls,
} from '../extension';

suite('Extension Test Suite', function () {
	this.timeout(10000);

	vscode.window.showInformationMessage('Start all tests.');

	test('Sample test', () => {
		assert.strictEqual(-1, [1, 2, 3].indexOf(5));
		assert.strictEqual(-1, [1, 2, 3].indexOf(0));
	});

	test('Restores relative markdown image sources for browser export', () => {
		const resourceUri = vscode.Uri.file('/workspace/docs/readme.md');
		const base = pathToFileURL(vscode.Uri.joinPath(resourceUri, '..').fsPath).toString();
		const expected = new URL(
			'images/diagram.png?cache=1#section',
			base.endsWith('/') ? base : `${base}/`
		).toString();

		const html = restoreOriginalImageSources(
			'<p><img src="vscode-webview://preview/image.png" data-src="images/diagram.png?cache=1#section" alt="diagram"></p>',
			resourceUri
		);

		assert.ok(html.includes(`src="${expected}"`));
		assert.ok(html.includes('data-src="images/diagram.png?cache=1#section"'));
	});

	test('Uses browser-style file URLs for local markdown image sources', () => {
		const resourceUri = vscode.Uri.file(
			path.join(os.tmpdir(), 'workspace', 'docs', 'readme.md')
		);
		const expected = pathToFileURL(
			path.join(os.tmpdir(), 'workspace', 'assets', 'Screenshot.png')
		).toString();
		const html = restoreOriginalImageSources(
			'<img src="vscode-webview://preview/image.png" data-src="../assets/Screenshot.png">',
			resourceUri
		);

		if (process.platform === 'win32') {
			assert.ok(html.toLowerCase().includes(`src="${expected}"`.toLowerCase()));
		} else {
			assert.ok(html.includes(`src="${expected}"`));
		}
		assert.ok(!html.includes('file:///d%3A/'));
	});

	test('Embeds local markdown image sources as data URIs', async () => {
		const tempRoot = vscode.Uri.file(
			path.join(os.tmpdir(), `markdown-preview-export-${Date.now()}`)
		);
		const imageUri = vscode.Uri.joinPath(tempRoot, 'assets', 'image.png');
		const resourceUri = vscode.Uri.joinPath(tempRoot, 'docs', 'readme.md');

		try {
			await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(tempRoot, 'assets'));
			await vscode.workspace.fs.writeFile(
				imageUri,
				Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
			);

			const html = await rewriteImageSources(
				'<img src="vscode-webview://preview/image.png" data-src="../assets/image.png">',
				resourceUri,
				true
			);

			assert.ok(html.includes('src="data:image/png;base64,iVBORw=="'));
			assert.ok(html.includes('data-src="../assets/image.png"'));
		} finally {
			try {
				await vscode.workspace.fs.delete(tempRoot, { recursive: true, useTrash: false });
			} catch {
				// ignore cleanup failures
			}
		}
	});

	test('Does not embed remote markdown image sources', async () => {
		const resourceUri = vscode.Uri.file('/workspace/docs/readme.md');
		const html = await rewriteImageSources(
			'<img src="https://example.com/image.png" data-src="https://example.com/image.png">',
			resourceUri,
			true
		);

		assert.ok(html.includes('src="https://example.com/image.png"'));
	});

	test('Escapes restored markdown image sources', () => {
		const resourceUri = vscode.Uri.file('/workspace/docs/readme.md');
		const html = restoreOriginalImageSources(
			'<img src="vscode-webview://preview/image.png" data-src="https://example.com/a.png?x=1&amp;y=2">',
			resourceUri
		);

		assert.ok(html.includes('src="https://example.com/a.png?x=1&amp;y=2"'));
	});

	test('Renders markdown through the VS Code markdown API', async () => {
		const document = await vscode.workspace.openTextDocument({
			content: '# Exported Preview',
			language: 'markdown',
		});

		const html = await vscode.commands.executeCommand<string>('markdown.api.render', document);

		assert.strictEqual(typeof html, 'string');
		assert.ok(html.includes('Exported Preview'));
		assert.ok(html.includes('<h1'));
	});

	test('Exports markdown.styles links for print media', () => {
		const resourceUri = vscode.Uri.file('/workspace/docs/readme.md');
		const links = getMarkdownPreviewStyleLinks(resourceUri, {
			scrollBeyondLastLine: false,
			wordWrap: false,
			markEditorSelection: false,
			fontFamily: undefined,
			fontSize: NaN,
			lineHeight: NaN,
			styles: ['https://example.com/preview.css'],
		});
		const userStyleLink = links.find((link) => link.includes('class="code-user-style"'));

		assert.ok(userStyleLink);
		assert.ok(userStyleLink.includes('media="all"'));
		assert.ok(!userStyleLink.includes('media="screen"'));
	});

	test('Builds beside-markdown output file URI', () => {
		const expected = path.join(os.tmpdir(), 'workspace', 'docs', 'readme.html');
		const sourceUri = vscode.Uri.file(
			path.join(os.tmpdir(), 'workspace', 'docs', 'readme.md')
		);
		const outputUri = getBesideMarkdownOutputUri(sourceUri);

		assert.strictEqual(outputUri?.scheme, 'file');
		if (process.platform === 'win32') {
			assert.strictEqual(outputUri?.fsPath.toLowerCase(), expected.toLowerCase());
		} else {
			assert.strictEqual(outputUri?.fsPath, expected);
		}
	});

	test('Builds beside-markdown output URI for WSL remote documents', () => {
		const sourceUri = vscode.Uri.parse('vscode-remote://wsl+Ubuntu/mnt/c/workspace/docs/readme.md');
		const outputUri = getBesideMarkdownOutputUri(sourceUri);

		assert.strictEqual(outputUri?.scheme, 'vscode-remote');
		assert.strictEqual(outputUri?.authority, 'wsl+Ubuntu');
		assert.strictEqual(outputUri?.path, '/mnt/c/workspace/docs/readme.html');
	});

	test('Converts WSL mounted paths to Windows browser file URLs', () => {
		assert.strictEqual(
			getWindowsFileUrlFromWslPath('/mnt/c/Program Files/Microsoft VS Code/markdown #1.css'),
			'file:///C:/Program%20Files/Microsoft%20VS%20Code/markdown%20%231.css'
		);
		assert.strictEqual(getWindowsFileUrlFromWslPath('/home/user/preview.css'), undefined);
	});

	test('Rewrites remote preview assets to the mounted Windows installation', () => {
		const html = [
			'<html>',
			'<head>',
			'\t<link rel="stylesheet" type="text/css" href="file:///home/user/.vscode-server/bin/5333c1dd/extensions/markdown-language-features/media/markdown.css">',
			'\t<link rel="stylesheet" type="text/css" href="file:///mnt/c/docs/user.css">',
			'\t<base href="file:///home/user/docs/readme.md">',
			'</head>',
			'<body></body>',
			'</html>',
		].join('\n');

		const rewritten = rewriteWslAssetUrls(html, {
			windowsExtensionsRoot: '/mnt/c/Program Files/Microsoft VS Code/resources/app/extensions',
			assetExists: () => true,
		});

		assert.ok(
			rewritten.includes(
				'href="file:///C:/Program%20Files/Microsoft%20VS%20Code/resources/app/extensions/markdown-language-features/media/markdown.css"'
			)
		);
		assert.ok(rewritten.includes('href="file:///C:/docs/user.css"'));
		assert.ok(!rewritten.includes('.vscode-server'));
		assert.ok(rewritten.includes('<base href="file:///home/user/docs/readme.md">'));
	});

	test('Inlines remote preview stylesheets when the Windows installation is unknown', () => {
		const html = [
			'<html>',
			'<head>',
			'\t<link rel="stylesheet" type="text/css" href="file:///home/user/.vscode-server/bin/5333c1dd/extensions/markdown-math/notebook-out/katex.min.css">',
			'</head>',
			'<body></body>',
			'</html>',
		].join('\n');

		const rewritten = rewriteWslAssetUrls(html, {
			allowNativeFileUrls: false,
			readAsset: (assetPath) =>
				assetPath.endsWith('.css')
					? Buffer.from('@font-face{src:url(fonts/KaTeX_Main-Regular.woff2) format("woff2");}')
					: Buffer.from('wOF2'),
		});

		assert.ok(!rewritten.includes('<link'));
		assert.ok(
			rewritten.includes(
				'<style data-source="file:///home/user/.vscode-server/bin/5333c1dd/extensions/markdown-math/notebook-out/katex.min.css">'
			)
		);
		assert.ok(rewritten.includes('url("data:font/woff2;base64,d09GMg==")'));
		assert.ok(rewritten.indexOf('<style') < rewritten.indexOf('</head>'));
	});

	test('Resolves remote preview stylesheets through the running VS Code installation', () => {
		const extensionsRoot = getPreviewAssetExtensionsRoot();
		assert.ok(extensionsRoot, 'expected the VS Code extensions folder to be detected');

		const html = '<link rel="stylesheet" href="file:///home/user/.vscode-server/bin/5333c1dd/extensions/markdown-language-features/media/markdown.css">';
		const rewritten = rewriteWslAssetUrls(html, { windowsExtensionsRoot: extensionsRoot });

		assert.ok(!rewritten.includes('.vscode-server'));
		assert.ok(rewritten.includes('markdown-language-features/media/markdown.css"'));
		assert.ok(rewritten.includes('href="file:///'));
	});

	test('Leaves preview assets untouched when the Windows installation is missing', () => {
		const html = '<link rel="stylesheet" href="file:///home/user/.vscode-server/bin/5333c1dd/extensions/markdown-language-features/media/markdown.css">';

		assert.strictEqual(rewriteWslAssetUrls(html, {}), html);
	});

	test('Builds beside-markdown output URI with unicode file names', () => {
		const fileName = 'Интеграция по B2B заявкам Провайдер-Дилер';
		const expected = path.join(os.tmpdir(), 'workspace', 'Провайдеры', `${fileName}.html`);
		const sourceUri = vscode.Uri.file(
			path.join(os.tmpdir(), 'workspace', 'Провайдеры', `${fileName}.md`)
		);
		const outputUri = getBesideMarkdownOutputUri(sourceUri);

		assert.strictEqual(outputUri?.scheme, 'file');
		if (process.platform === 'win32') {
			assert.strictEqual(outputUri?.fsPath.toLowerCase(), expected.toLowerCase());
		} else {
			assert.strictEqual(outputUri?.fsPath, expected);
		}
	});

	test('Builds Windows shell command with encoded unicode path', () => {
		const filePath = 'e:\\GoogleDrive\\ISP\\Провайдеры\\Партнёры\\Дом.ру\\B2B\\API-and-LK\\Интеграция по B2B заявкам Провайдер-Дилер.html';
		const command = getWindowsOpenFileCommand(filePath);
		const encodedCommandIndex = command.args.indexOf('-EncodedCommand') + 1;
		const script = Buffer.from(command.args[encodedCommandIndex], 'base64').toString('utf16le');

		assert.strictEqual(command.executable, 'powershell.exe');
		assert.ok(command.args.includes('-EncodedCommand'));
		assert.ok(!command.args.some((arg) => arg.includes('Провайдеры')));
		assert.ok(script.includes('[Convert]::FromBase64String'));
		assert.ok(script.includes('Invoke-Item -LiteralPath $target -ErrorAction Stop'));
		assert.ok(!script.includes('Провайдеры'));
	});

	test('Does not build beside-markdown output URI for untitled documents', () => {
		const outputUri = getBesideMarkdownOutputUri(vscode.Uri.parse('untitled:Untitled-1'));

		assert.strictEqual(outputUri, undefined);
	});

	test('Leaves documents without diagrams untouched by the Mermaid step', async () => {
		const html = '<html><body><pre><code class="language-js">const a = 1;</code></pre></body></html>';

		assert.strictEqual(await injectMermaidSupport(html, vscode.Uri.file('/docs/readme.md')), html);
	});

	test('Inlines a classic Mermaid renderer for exported diagrams', async function () {
		// Reading the multi-megabyte bundle can be slow the first time it is pulled from disk.
		this.timeout(60000);

		const html = [
			'<html>',
			'<body>',
			'<pre style="all: unset;"><div class="mermaid">graph TD;\n    A--&gt;B;</div></pre>',
			'</body>',
			'</html>',
		].join('\n');

		const injected = await injectMermaidSupport(html, vscode.Uri.file('/docs/readme.md'));

		assert.notStrictEqual(injected, html);
		// The built-in preview ships Mermaid as an ES module graph, which browsers refuse to load
		// from file:// URLs, so the renderer has to be inlined as a classic script.
		assert.ok(injected.includes('<script>'));
		assert.ok(!injected.includes('type="module"'));
		assert.ok(injected.includes('mermaid.initialize('));
		assert.ok(injected.includes('mermaid.run('));
		assert.ok(injected.includes('graph TD;'));
		assert.ok(injected.lastIndexOf('mermaid.initialize(') < injected.lastIndexOf('</body>'));
		assert.ok(injected.trimEnd().endsWith('</html>'));
	});

	test('Registers the cancel command exactly once per activation', async () => {
		const extension = vscode.extensions.getExtension('jonlester.markdown-preview-export');
		assert.ok(extension, 'expected the extension under test to be installed');

		await extension.activate();

		const commands = await vscode.commands.getCommands(true);
		assert.ok(commands.includes('markdown.cancelPreviewExport'));

		// Cancelling without an active export must stay a no-op instead of failing, and it must
		// never re-register the command (which used to throw "command already exists").
		await vscode.commands.executeCommand('markdown.cancelPreviewExport');
		await vscode.commands.executeCommand('markdown.cancelPreviewExport');
	});

	test('Injects the webview base layer and the theme variables before </head>', () => {
		const html = '<html><head><meta charset="utf-8"></head><body></body></html>';

		const injected = injectPreviewThemeStyles(html);

		assert.ok(injected.includes('<style id="_defaultStyles">'));
		assert.ok(injected.includes('@layer vscode-default'));
		assert.ok(injected.includes('--vscode-editor-foreground'));
		assert.ok(injected.indexOf('<style') < injected.indexOf('</head>'));
		assert.ok(injected.includes('<body></body>'));
	});

	test('Defines every theme variable the preview stylesheets rely on', () => {
		const declarations = getPreviewThemeColorDeclarations();

		for (const variable of [
			'--vscode-editor-foreground',
			'--vscode-editor-background',
			'--vscode-editor-font-family',
			'--vscode-textCodeBlock-background',
			'--vscode-textLink-foreground',
			'--vscode-textPreformat-foreground',
			'--vscode-textBlockQuote-background',
			'--vscode-widget-border',
			'--vscode-scrollbarSlider-background',
			'--vscode-font-family',
			'--text-link-decoration',
		]) {
			assert.ok(declarations.includes(`${variable}: `), `expected ${variable} to be declared`);
		}
	});
});
