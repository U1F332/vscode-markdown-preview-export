import * as vscode from 'vscode';
import type MarkdownIt from 'markdown-it';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

// well-known identifiers used in multiple places
const CONTEXT_HAS_PROVIDER = 'markdownPreviewExport.hasProvider';
const CMD_EXPORT_PREVIEW = 'markdown.exportPreview';
const CMD_CANCEL_PREVIEW = 'markdown.cancelPreviewExport';
const STATUS_TEXT_EXPORTING = "$(loading~spin) Exporting preview... $(x) Cancel";
const CONFIG_SECTION = 'markdownPreviewExport';
const CONFIG_EMBED_LOCAL_IMAGES = 'embedLocalImages';
const CONFIG_OUTPUT_MODE = 'outputMode';
const OUTPUT_MODE_TEMP = 'temp';
const OUTPUT_MODE_BESIDE_MARKDOWN = 'besideMarkdown';
const OUTPUT_MODE_ASK = 'ask';
const DEFAULT_OUTPUT_MODE = OUTPUT_MODE_BESIDE_MARKDOWN;
const DEFAULT_OUTPUT_FILE_NAME = 'markdown-preview.html';
const OPEN_IN_BROWSER_LABEL = 'Open in Browser';
const REVEAL_IN_EXPLORER_LABEL = 'Reveal in Explorer';
const COPY_PATH_LABEL = 'Copy Path';
const EXTENSION_ID = 'jonlester.markdown-preview-export';
const MERMAID_MEDIA_FOLDER = 'media';
const MERMAID_SCRIPT_FILE = 'mermaid.min.js';
const MERMAID_DEFAULT_MAX_TEXT_SIZE = 50000;
const MERMAID_DIAGRAM_ATTRIBUTE = /class=["'][^"']*\bmermaid\b[^"']*["']/i;

const IMAGE_MIME_TYPES: Record<string, string> = {
	'.apng': 'image/apng',
	'.avif': 'image/avif',
	'.bmp': 'image/bmp',
	'.gif': 'image/gif',
	'.ico': 'image/x-icon',
	'.jpeg': 'image/jpeg',
	'.jpg': 'image/jpeg',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
	'.tif': 'image/tiff',
	'.tiff': 'image/tiff',
	'.webp': 'image/webp',
};

type OutputMode =
	| typeof OUTPUT_MODE_TEMP
	| typeof OUTPUT_MODE_BESIDE_MARKDOWN
	| typeof OUTPUT_MODE_ASK;

type WindowsOpenFileCommand = {
	executable: string;
	args: string[];
};

type PreviewProvider = {
	isDisposed?: boolean;
	cspSource?: string;
	asWebviewUri?: (resource: vscode.Uri) => vscode.Uri;
	_contentProvider?: {
		renderDocument?: (...args: unknown[]) => Promise<{ html: string }>;
	};
	_previewConfigurations?: unknown;
	state?: unknown;
	_imageInfo?: unknown;
};

type MarkdownPreviewSettings = {
	scrollBeyondLastLine: boolean;
	wordWrap: boolean;
	markEditorSelection: boolean;
	fontFamily: string | undefined;
	fontSize: number;
	lineHeight: number;
	styles: string[];
};

type MermaidSettings = {
	lightTheme: string;
	darkTheme: string;
	maxTextSize: number;
};

// main helper object
const markdownHelper = (() => {
	let cache:
		| {
				ResourceUri: vscode.Uri;
				Provider: PreviewProvider;
		  }
		| undefined = undefined;

	return {
		update: ([, , env]: any[]): void => {
			if (!env || !env.currentDocument || !env.resourceProvider) {
				// The markdown render API also runs markdown-it plugins but does not provide
				// a webview resource provider. Ignore those renders so they do not invalidate
				// the currently active preview cache.
				return;
			}

			cache = {
				ResourceUri: env.currentDocument,
				Provider: env.resourceProvider,
			};

			// Indicate that we now have a valid preview provider reference
			void vscode.commands.executeCommand('setContext', CONTEXT_HAS_PROVIDER, true);
		},

		render: async (token: vscode.CancellationToken) => {
			console.log('Attempting to export markdown preview');

			if (cache === undefined || cache.Provider.isDisposed) {
				// If provider is not available anymore, clear the context so the menu hides
				void vscode.commands.executeCommand('setContext', CONTEXT_HAS_PROVIDER, false);
				return Promise.reject('No preview provider found');
			}

			const resourceUri = cache?.ResourceUri;
			const provider = cache?.Provider;
			let document: vscode.TextDocument;

			try {
				document = await vscode.workspace.openTextDocument(resourceUri);
			} catch (error) {
				console.error('Error retrieving file information:', error);
				vscode.window.showErrorMessage(
					`Unable to load source document: ${resourceUri.toString()}`
				);
				return Promise.reject('Unable to load source document');
			}

			const html = await renderPreviewDocument(document, provider, token);
			if (token.isCancellationRequested) {
				return;
			}

			const outFile = await getOutputFile(document);
			if (outFile === undefined || token.isCancellationRequested) {
				return;
			}

			const encoder = new TextEncoder();
			const data = encoder.encode(html);
			try {
				await vscode.workspace.fs.writeFile(outFile, data);
			} catch (error) {
				console.error('Error writing file:', error);
				vscode.window.showErrorMessage(`Failed to save markdown preview: ${error}`);
				return;
			}

			await showSaveActions(outFile);
		},
	};
})();

async function getOutputFile(document: vscode.TextDocument): Promise<vscode.Uri | undefined> {
	const outputMode = getOutputModeConfiguration(document.uri);
	if (outputMode === OUTPUT_MODE_ASK) {
		return vscode.window.showSaveDialog({
			defaultUri: getBesideMarkdownOutputUri(document.uri) ?? getTempOutputUri(),
			filters: {
				HTML: ['html', 'htm'],
			},
			saveLabel: 'Export Preview',
			title: 'Export Markdown Preview',
		});
	}
	if (outputMode === OUTPUT_MODE_BESIDE_MARKDOWN) {
		const outputUri = getBesideMarkdownOutputUri(document.uri);
		if (outputUri) {
			return outputUri;
		}
		void vscode.window.showWarningMessage(
			'Unable to save beside the current Markdown document. Falling back to the temporary folder.'
		);
	}
	return getTempOutputUri();
}

function getOutputModeConfiguration(resourceUri: vscode.Uri): OutputMode {
	const value = vscode.workspace
		.getConfiguration(CONFIG_SECTION, resourceUri)
		.get<string>(CONFIG_OUTPUT_MODE, DEFAULT_OUTPUT_MODE);

	switch (value) {
		case OUTPUT_MODE_BESIDE_MARKDOWN:
		case OUTPUT_MODE_ASK:
		case OUTPUT_MODE_TEMP:
			return value;
		default:
			return DEFAULT_OUTPUT_MODE;
	}
}

function getTempOutputUri(): vscode.Uri {
	return vscode.Uri.file(path.join(os.tmpdir(), DEFAULT_OUTPUT_FILE_NAME));
}

export function getBesideMarkdownOutputUri(resourceUri: vscode.Uri): vscode.Uri | undefined {
	const fileName = getOutputFileName(resourceUri);
	if (resourceUri.scheme === 'untitled') {
		return undefined;
	}
	if (resourceUri.scheme === 'file') {
		return vscode.Uri.file(path.join(path.dirname(resourceUri.fsPath), fileName));
	}
	return resourceUri.with({
		fragment: '',
		path: path.posix.join(path.posix.dirname(resourceUri.path), fileName),
		query: '',
	});
}

function getOutputFileName(resourceUri: vscode.Uri): string {
	const sourcePath = resourceUri.scheme === 'file' ? resourceUri.fsPath : resourceUri.path;
	const name = path.basename(sourcePath, path.extname(sourcePath));
	return `${name || 'markdown-preview'}.html`;
}

async function showSaveActions(outFile: vscode.Uri): Promise<void> {
	const message = `Markdown preview saved to ${getDisplayPath(outFile)}`;
	const selection = await vscode.window.showInformationMessage(
		message,
		OPEN_IN_BROWSER_LABEL,
		REVEAL_IN_EXPLORER_LABEL,
		COPY_PATH_LABEL
	);

	try {
		if (selection === OPEN_IN_BROWSER_LABEL) {
			await openOutputFileInBrowser(outFile);
		} else if (selection === REVEAL_IN_EXPLORER_LABEL) {
			await vscode.commands.executeCommand('revealFileInOS', outFile);
		} else if (selection === COPY_PATH_LABEL) {
			await vscode.env.clipboard.writeText(getDisplayPath(outFile));
		}
	} catch (error) {
		console.error(`Error running save action "${selection}":`, error);
		vscode.window.showErrorMessage(`Failed to ${selection?.toLowerCase()}: ${getErrorMessage(error)}`);
	}
}

function getDisplayPath(uri: vscode.Uri): string {
	return uri.scheme === 'file' ? uri.fsPath : uri.toString();
}

async function openOutputFileInBrowser(outFile: vscode.Uri): Promise<void> {
	if (process.platform === 'win32' && outFile.scheme === 'file' && !vscode.env.remoteName) {
		await spawnWindowsOpenCommand(getWindowsOpenFileCommand(outFile.fsPath));
		return;
	}

	const opened = await vscode.env.openExternal(outFile);
	if (!opened) {
		throw new Error('VS Code reported that the file could not be opened.');
	}
}

function spawnWindowsOpenCommand(command: WindowsOpenFileCommand): Promise<void> {
	const { executable, args } = command;
	return new Promise((resolve, reject) => {
		const child = spawn(executable, args, {
			windowsHide: true,
		});
		const outputChunks: Buffer[] = [];
		let settled = false;
		const finish = (error?: Error) => {
			if (settled) {
				return;
			}
			settled = true;
			error ? reject(error) : resolve();
		};

		child.stdout?.on('data', (chunk: Buffer) => outputChunks.push(chunk));
		child.stderr?.on('data', (chunk: Buffer) => outputChunks.push(chunk));
		child.once('error', finish);
		child.once('exit', (code, signal) => {
			if (code === 0) {
				finish();
				return;
			}
			const reason = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
			const output = Buffer.concat(outputChunks).toString('utf8').trim();
			const detail = output ? ` ${output}` : '';
			finish(new Error(`Windows default file opener failed with ${reason}.${detail}`));
		});
	});
}

export function getWindowsOpenFileCommand(filePath: string): WindowsOpenFileCommand {
	const encodedPath = Buffer.from(filePath, 'utf8').toString('base64');
	const script = [
		`$target = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))`,
		'Invoke-Item -LiteralPath $target -ErrorAction Stop',
	].join('; ');

	return {
		executable: 'powershell.exe',
		args: [
			'-NoLogo',
			'-NoProfile',
			'-NonInteractive',
			'-EncodedCommand',
			Buffer.from(script, 'utf16le').toString('base64'),
		],
	};
}

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function renderPreviewDocument(
	document: vscode.TextDocument,
	provider: PreviewProvider,
	token: vscode.CancellationToken
): Promise<string> {
	const legacyHtml = await tryRenderWithPreviewProvider(document, provider, token);
	const html = legacyHtml !== undefined
		? legacyHtml
		: await renderMarkdownDocument(document, token);
	const htmlWithImages = await rewriteImageSources(
		html,
		document.uri,
		getEmbedLocalImagesConfiguration(document.uri),
		token
	);
	const rewrittenHtml = await rewriteRemoteAssetUrls(htmlWithImages);
	return injectMermaidSupport(rewrittenHtml, document.uri);
}

async function tryRenderWithPreviewProvider(
	document: vscode.TextDocument,
	provider: PreviewProvider,
	token: vscode.CancellationToken
): Promise<string | undefined> {
	if (typeof provider._contentProvider?.renderDocument !== 'function') {
		return undefined;
	}

	const webviewResourceProvider = {
		cspSource: provider.cspSource ?? '',
		asWebviewUri: (resource: vscode.Uri): vscode.Uri => {
			return resource;
		},
	};
	const result = await provider._contentProvider.renderDocument(
		document,
		webviewResourceProvider,
		provider._previewConfigurations,
		undefined,
		undefined,
		provider.state,
		provider._imageInfo,
		token
	);

	return appendThemeClass(bodyFromMetaContent(result.html));
}

async function renderMarkdownDocument(
	document: vscode.TextDocument,
	token: vscode.CancellationToken
): Promise<string> {
	const bodyContent = await vscode.commands.executeCommand<string>(
		'markdown.api.render',
		document
	);
	if (token.isCancellationRequested) {
		return '';
	}
	if (typeof bodyContent !== 'string') {
		throw new Error('VS Code Markdown renderer did not return HTML');
	}

	const bodyHtml = `<div class="markdown-body" dir="auto">${bodyContent}<div class="code-line" data-line="${document.lineCount}"></div></div>`;
	return buildExportDocument(document.uri, bodyHtml);
}

function getEmbedLocalImagesConfiguration(resourceUri: vscode.Uri): boolean {
	return vscode.workspace
		.getConfiguration(CONFIG_SECTION, resourceUri)
		.get(CONFIG_EMBED_LOCAL_IMAGES, true);
}

function buildExportDocument(resourceUri: vscode.Uri, bodyHtml: string): string {
	const settings = getMarkdownPreviewSettings(resourceUri);
	const themeId = getColorTheme();
	const bodyClasses = [
		'vscode-body',
		themeId,
		settings.scrollBeyondLastLine ? 'scrollBeyondLastLine' : '',
		settings.wordWrap ? 'wordWrap' : '',
		settings.markEditorSelection ? 'showEditorSelection' : '',
	].filter(Boolean);

	return `<!DOCTYPE html>
<html style="${escapeHtmlAttribute(getMarkdownPreviewStyle(settings))}">
<head>
	<meta http-equiv="Content-type" content="text/html;charset=UTF-8">
	${getMarkdownPreviewStyleLinks(resourceUri, settings).join('\n\t')}
	<base href="${escapeHtmlAttribute(uriToBrowserUrl(resourceUri))}">
</head>
<body class="${escapeHtmlAttribute(bodyClasses.join(' '))}">
	${bodyHtml}
</body>
</html>`;
}

function getMarkdownPreviewSettings(resourceUri: vscode.Uri): MarkdownPreviewSettings {
	const editorConfig = vscode.workspace.getConfiguration('editor', resourceUri);
	const markdownConfig = vscode.workspace.getConfiguration('markdown', resourceUri);
	const markdownEditorConfig = vscode.workspace.getConfiguration('[markdown]', resourceUri) as any;

	let wordWrap = editorConfig.get('wordWrap', 'off') !== 'off';
	if (markdownEditorConfig?.['editor.wordWrap']) {
		wordWrap = markdownEditorConfig['editor.wordWrap'] !== 'off';
	}

	return {
		scrollBeyondLastLine: editorConfig.get('scrollBeyondLastLine', false),
		wordWrap,
		markEditorSelection: markdownConfig.get('preview.markEditorSelection', true),
		fontFamily: markdownConfig.get('preview.fontFamily', undefined),
		fontSize: Math.max(8, +markdownConfig.get('preview.fontSize', NaN)),
		lineHeight: Math.max(0.6, +markdownConfig.get('preview.lineHeight', NaN)),
		styles: markdownConfig.get('styles', []),
	};
}

function getMarkdownPreviewStyle(settings: MarkdownPreviewSettings): string {
	return [
		settings.fontFamily ? `--markdown-font-family: ${settings.fontFamily};` : '',
		isNaN(settings.fontSize) ? '' : `--markdown-font-size: ${settings.fontSize}px;`,
		isNaN(settings.lineHeight) ? '' : `--markdown-line-height: ${settings.lineHeight};`,
	].join(' ');
}

export function getMarkdownPreviewStyleLinks(
	resourceUri: vscode.Uri,
	settings: MarkdownPreviewSettings
): string[] {
	const links = getContributedMarkdownPreviewStyleUris().map((styleUri) => {
		return `<link rel="stylesheet" type="text/css" href="${escapeHtmlAttribute(uriToBrowserUrl(styleUri))}">`;
	});

	for (const style of settings.styles) {
		if (typeof style !== 'string') {
			continue;
		}
		links.push(
			`<link rel="stylesheet" class="code-user-style" data-source="${escapeHtmlAttribute(style)}" href="${escapeHtmlAttribute(resolveMarkdownStyle(style, resourceUri))}" type="text/css" media="all">`
		);
	}

	return links;
}

function getContributedMarkdownPreviewStyleUris(): vscode.Uri[] {
	const styleUris: vscode.Uri[] = [];
	for (const extension of vscode.extensions.all) {
		const contributedStyles = extension.packageJSON?.contributes?.['markdown.previewStyles'];
		if (!Array.isArray(contributedStyles)) {
			continue;
		}
		const extensionUri = getWslMountedVscodeExtensionUri(extension.id) ?? extension.extensionUri;
		for (const style of contributedStyles) {
			if (typeof style !== 'string') {
				continue;
			}
			try {
				styleUris.push(vscode.Uri.joinPath(extensionUri, style));
			} catch (error) {
				console.warn(`Unable to resolve markdown preview style ${style}`, error);
			}
		}
	}
	return styleUris;
}

/**
 * The Mermaid renderer used by the built-in Markdown preview is an ES module graph that browsers
 * refuse to load from a `file://` page, so the export bundles a self-contained classic script
 * instead and inlines it whenever the document contains diagrams.
 */
export async function getMermaidScriptTag(
	html: string,
	resourceUri: vscode.Uri
): Promise<string | undefined> {
	if (!MERMAID_DIAGRAM_ATTRIBUTE.test(html)) {
		return undefined;
	}

	const bundle = await getMermaidBundleSource();
	if (bundle === undefined) {
		return undefined;
	}

	return `<script>${bundle}</script>
	${getMermaidBootstrapScript(resourceUri)}`;
}

export async function injectMermaidSupport(
	html: string,
	resourceUri: vscode.Uri
): Promise<string> {
	const scriptTags = await getMermaidScriptTag(html, resourceUri);
	if (scriptTags === undefined) {
		return html;
	}

	const bodyEndIndex = html.toLowerCase().lastIndexOf('</body>');
	if (bodyEndIndex < 0) {
		return `${html}\n${scriptTags}`;
	}
	return `${html.slice(0, bodyEndIndex)}${scriptTags}\n${html.slice(bodyEndIndex)}`;
}

function getMermaidBootstrapScript(resourceUri: vscode.Uri): string {
	const settings = getMermaidSettings(resourceUri);
	const dark = isDarkColorTheme();
	const theme = resolveMermaidTheme(dark ? settings.darkTheme : settings.lightTheme, dark);

	return `<script>
	(function () {
		var diagrams = document.querySelectorAll('.mermaid');
		if (!diagrams.length || typeof mermaid === 'undefined') {
			return;
		}
		mermaid.initialize({
			startOnLoad: false,
			securityLevel: 'strict',
			theme: ${JSON.stringify(theme)},
			maxTextSize: ${JSON.stringify(settings.maxTextSize)}
		});
		mermaid.run({ nodes: Array.prototype.slice.call(diagrams) }).catch(function (error) {
			console.error('Unable to render Mermaid diagram', error);
		});
	})();
</script>`;
}

function getMermaidSettings(resourceUri: vscode.Uri): MermaidSettings {
	const config = vscode.workspace.getConfiguration('markdown-mermaid', resourceUri);
	return {
		lightTheme: config.get<string>('lightModeTheme', 'vscode'),
		darkTheme: config.get<string>('darkModeTheme', 'vscode'),
		maxTextSize: config.get<number>('maxTextSize', MERMAID_DEFAULT_MAX_TEXT_SIZE),
	};
}

/**
 * The `vscode` theme relies on the `--vscode-*` variables of the preview webview, which are not
 * available in an exported file, so it falls back to the closest built-in Mermaid theme.
 */
function resolveMermaidTheme(configuredTheme: string, dark: boolean): string {
	if (!configuredTheme || configuredTheme === 'vscode') {
		return dark ? 'dark' : 'default';
	}
	return configuredTheme;
}

function isDarkColorTheme(): boolean {
	const kind = vscode.window.activeColorTheme.kind;
	return kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast;
}

function getMermaidBundlePath(): string | undefined {
	const root = getExtensionRootPath();
	return root ? path.join(root, MERMAID_MEDIA_FOLDER, MERMAID_SCRIPT_FILE) : undefined;
}

/**
 * Reading the bundle costs a few megabytes, so the text is cached for the lifetime of the
 * extension host. The read is asynchronous (and shared between concurrent exports) because a
 * synchronous multi-megabyte read freezes the whole extension host while the file is loaded.
 */
let mermaidBundleSource: Promise<string | undefined> | undefined;

function getMermaidBundleSource(): Promise<string | undefined> {
	if (mermaidBundleSource === undefined) {
		mermaidBundleSource = readMermaidBundleSource();
	}
	return mermaidBundleSource;
}

async function readMermaidBundleSource(): Promise<string | undefined> {
	const bundlePath = getMermaidBundlePath();
	if (bundlePath === undefined) {
		console.warn(
			`Unable to locate ${MERMAID_SCRIPT_FILE}; Mermaid diagrams are exported as plain text.`
		);
		return undefined;
	}

	try {
		return await fs.promises.readFile(bundlePath, 'utf8');
	} catch (error) {
		console.warn(
			`Unable to read ${MERMAID_SCRIPT_FILE}; Mermaid diagrams are exported as plain text.`,
			error
		);
		return undefined;
	}
}

function getExtensionRootPath(): string | undefined {
	const extension = vscode.extensions.getExtension(EXTENSION_ID);
	if (extension) {
		return extension.extensionUri.fsPath;
	}
	const moduleRoot = path.join(__dirname, '..');
	return fs.existsSync(path.join(moduleRoot, 'package.json')) ? moduleRoot : undefined;
}

function resolveMarkdownStyle(style: string, resourceUri: vscode.Uri): string {
	if (!style || isExternalUri(style)) {
		return style;
	}
	if (/^[a-z]:[\\/]/i.test(style) || style.startsWith('/')) {
		return uriToBrowserUrl(vscode.Uri.file(style));
	}
	if (isUriString(style)) {
		const uri = vscode.Uri.parse(style);
		return uri.scheme === 'file' ? uriToBrowserUrl(uri) : style;
	}

	const workspaceFolder = vscode.workspace.getWorkspaceFolder(resourceUri);
	const baseUri = workspaceFolder?.uri ?? vscode.Uri.joinPath(resourceUri, '..');
	return resolveRelativeBrowserUrl(style, baseUri);
}

/**
 * Replaces the first <script> tag inside <body> with the decoded HTML content
 * from the <meta id="vscode-markdown-preview-data"> tag's "data-initial-md-content" attribute.
 * @param html The HTML document as a string.
 * @returns The modified HTML string.
 */
function bodyFromMetaContent(html: string): string {
	// 1. Extract the meta tag's data-initial-md-content attribute
	const metaMatch = html.match(
		/(<meta[^>]+id=["']vscode-markdown-preview-data["'][^>]+)data-initial-md-content=["']([^"']*)["']([^>]*>)/i
	);
	if (!metaMatch) {
		// If not found, return html unchanged
		return html;
	}

	// HTML decode the attribute value
	const encodedContent = metaMatch[2];
	const decodedContent = unescapeAttribute(encodedContent);

	// Remove the data-initial-md-content attribute from the meta tag
	const metaTagWithAttr = metaMatch[0];
	const metaTagWithoutAttr = metaMatch[1] + metaMatch[3];
	const htmlWithoutAttr = html.replace(metaTagWithAttr, metaTagWithoutAttr);

	// Replace the first <script> tag inside <body> with the decoded content
	return htmlWithoutAttr.replace(
		/(<body[^>]*>[\s\S]*?)(<script\b[^>]*>[\s\S]*?<\/script>)/i,
		(_match, before) => {
			return before + decodedContent;
		}
	);
}

/**
 * Decodes HTML entities in a string (basic implementation).
 * @param str The encoded HTML string.
 * @returns The decoded string.
 */
function unescapeAttribute(str: string): string {
	return str
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');
}

function escapeHtmlAttribute(str: string): string {
	return str
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

export function restoreOriginalImageSources(html: string, resourceUri: vscode.Uri): string {
	return html.replace(/<img\b[^>]*>/gi, (tag) => {
		const dataSrc = getHtmlAttribute(tag, 'data-src');
		if (!dataSrc) {
			return tag;
		}
		return setHtmlAttribute(tag, 'src', resolveMarkdownResource(dataSrc, resourceUri));
	});
}

export async function rewriteImageSources(
	html: string,
	resourceUri: vscode.Uri,
	embedLocalImages: boolean,
	token?: vscode.CancellationToken
): Promise<string> {
	const imageTag = /<img\b[^>]*>/gi;
	let result = '';
	let lastIndex = 0;
	let match: RegExpExecArray | null;

	while ((match = imageTag.exec(html)) !== null) {
		result += html.slice(lastIndex, match.index);
		result += await rewriteImageTag(match[0], resourceUri, embedLocalImages, token);
		lastIndex = imageTag.lastIndex;
	}

	return result + html.slice(lastIndex);
}

async function rewriteImageTag(
	tag: string,
	resourceUri: vscode.Uri,
	embedLocalImages: boolean,
	token?: vscode.CancellationToken
): Promise<string> {
	if (token?.isCancellationRequested) {
		return tag;
	}

	const source = getHtmlAttribute(tag, 'data-src') ?? getHtmlAttribute(tag, 'src');
	if (!source) {
		return tag;
	}

	if (embedLocalImages) {
		const localResource = resolveLocalMarkdownResource(source, resourceUri);
		if (localResource) {
			const dataUri = await tryReadImageAsDataUri(localResource);
			if (dataUri) {
				return setHtmlAttribute(tag, 'src', dataUri);
			}
		}
	}

	return setHtmlAttribute(tag, 'src', resolveMarkdownResource(source, resourceUri));
}

function getHtmlAttribute(tag: string, name: string): string | undefined {
	const match = tag.match(
		new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
	);
	return match ? unescapeAttribute(match[2] ?? match[3] ?? match[4] ?? '') : undefined;
}

function setHtmlAttribute(tag: string, name: string, value: string): string {
	const escapedValue = escapeHtmlAttribute(value);
	const attribute = new RegExp(`(\\s${name}\\s*=\\s*)("[^"]*"|'[^']*'|[^\\s>]+)`, 'i');
	if (attribute.test(tag)) {
		return tag.replace(attribute, (_match, prefix) => `${prefix}"${escapedValue}"`);
	}
	return tag.replace(/\/?>$/, (end) => ` ${name}="${escapedValue}"${end}`);
}

function resolveMarkdownResource(source: string, resourceUri: vscode.Uri): string {
	if (!source || isExternalUri(source)) {
		return source;
	}
	if (/^[a-z]:[\\/]/i.test(source)) {
		return uriToBrowserUrl(vscode.Uri.file(source));
	}
	if (isUriString(source)) {
		const uri = vscode.Uri.parse(source);
		return uri.scheme === 'file' ? uriToBrowserUrl(uri) : source;
	}
	if (source.startsWith('/')) {
		const workspaceFolder = vscode.workspace.getWorkspaceFolder(resourceUri);
		if (workspaceFolder) {
			return uriToBrowserUrl(vscode.Uri.joinPath(workspaceFolder.uri, source.replace(/^\/+/, '')));
		}
		return uriToBrowserUrl(vscode.Uri.file(source));
	}
	return resolveRelativeBrowserUrl(source, vscode.Uri.joinPath(resourceUri, '..'));
}

function resolveLocalMarkdownResource(
	source: string,
	resourceUri: vscode.Uri
): vscode.Uri | undefined {
	if (!source || isExternalUri(source)) {
		return undefined;
	}
	if (/^[a-z]:[\\/]/i.test(source)) {
		return vscode.Uri.file(stripQueryAndFragment(source));
	}
	if (isUriString(source)) {
		const uri = vscode.Uri.parse(source);
		return uri.scheme === 'file' ? uri.with({ query: '', fragment: '' }) : undefined;
	}
	if (source.startsWith('/')) {
		const pathWithoutQuery = stripQueryAndFragment(source).replace(/^\/+/, '');
		const workspaceFolder = vscode.workspace.getWorkspaceFolder(resourceUri);
		if (workspaceFolder) {
			return vscode.Uri.joinPath(workspaceFolder.uri, pathWithoutQuery);
		}
		return vscode.Uri.file(stripQueryAndFragment(source));
	}
	return vscode.Uri.joinPath(
		vscode.Uri.joinPath(resourceUri, '..'),
		stripQueryAndFragment(source)
	);
}

function stripQueryAndFragment(value: string): string {
	return value.replace(/[?#].*$/, '');
}

async function tryReadImageAsDataUri(uri: vscode.Uri): Promise<string | undefined> {
	try {
		const data = await vscode.workspace.fs.readFile(uri);
		const mimeType = getImageMimeType(uri);
		return `data:${mimeType};base64,${Buffer.from(data).toString('base64')}`;
	} catch (error) {
		console.warn(`Unable to embed local markdown image ${uri.toString()}`, error);
		return undefined;
	}
}

function getImageMimeType(uri: vscode.Uri): string {
	return IMAGE_MIME_TYPES[path.extname(uri.fsPath).toLowerCase()] ?? 'application/octet-stream';
}

function resolveRelativeBrowserUrl(reference: string, baseDirectory: vscode.Uri): string {
	try {
		const base = uriToBrowserUrl(baseDirectory);
		return new URL(reference, base.endsWith('/') ? base : `${base}/`).toString();
	} catch {
		return reference;
	}
}

function uriToBrowserUrl(uri: vscode.Uri): string {
	if (isWslRemote()) {
		const wslPath = uri.scheme === 'file'
			? uri.fsPath
			: uri.scheme === 'vscode-remote' && uri.authority.toLowerCase().startsWith('wsl+')
				? uri.path
				: undefined;
		if (wslPath) {
			const windowsFileUrl = getWindowsFileUrlFromWslPath(wslPath);
			if (windowsFileUrl) {
				return windowsFileUrl;
			}
		}
	}
	return uri.scheme === 'file' ? pathToFileURL(uri.fsPath).toString() : uri.toString();
}

export function getWindowsFileUrlFromWslPath(wslPath: string): string | undefined {
	const match = wslPath.match(/^\/mnt\/([a-z])(?:\/(.*))?$/i);
	if (!match) {
		return undefined;
	}
	const drive = match[1].toUpperCase();
	const encodedPath = (match[2] ?? '').split('/').map(encodeURIComponent).join('/');
	return `file:///${drive}:/${encodedPath}`;
}

function isWslRemote(): boolean {
	return vscode.env.remoteName?.toLowerCase().startsWith('wsl') ?? false;
}

type WslVscodeInstall = {
	extensionsRoot: string;
	extensions: Map<string, vscode.Uri>;
};

let wslVscodeInstall: WslVscodeInstall | undefined;

function getWslMountedVscodeInstall(): WslVscodeInstall | undefined {
	if (!isWslRemote()) {
		return undefined;
	}
	wslVscodeInstall ??= findWslMountedVscodeInstall();
	return wslVscodeInstall;
}

function getWslMountedVscodeExtensionUri(extensionId: string): vscode.Uri | undefined {
	return getWslMountedVscodeInstall()?.extensions.get(extensionId.toLowerCase());
}

function findWslMountedVscodeInstall(): WslVscodeInstall | undefined {
	let fallback: WslVscodeInstall | undefined;
	for (const installRoot of getWslMountedVscodeInstallCandidates()) {
		const extensionsRoot = path.posix.join(installRoot, 'resources', 'app', 'extensions');
		if (!fs.existsSync(extensionsRoot)) {
			continue;
		}
		const extensions = readWslMountedExtensions(extensionsRoot);
		if (!extensions.has('vscode.markdown-language-features')) {
			continue;
		}
		const install: WslVscodeInstall = { extensionsRoot, extensions };
		if (isMatchingVscodeVersion(installRoot)) {
			return install;
		}
		fallback ??= install;
	}
	if (!fallback) {
		console.warn(
			'Unable to locate the Windows VS Code installation under the WSL /mnt mounts; built-in preview styles will be inlined into the exported HTML.'
		);
	}
	return fallback;
}

function readWslMountedExtensions(extensionsRoot: string): Map<string, vscode.Uri> {
	const extensions = new Map<string, vscode.Uri>();
	const entries = readDirectoryEntries(extensionsRoot);
	if (entries.length === 0) {
		return extensions;
	}
	for (const entry of entries) {
		if (!entry.isDirectory()) {
			continue;
		}
		const extensionPath = path.posix.join(extensionsRoot, entry.name);
		try {
			const packageJson = JSON.parse(
				fs.readFileSync(path.posix.join(extensionPath, 'package.json'), 'utf8')
			) as { name?: unknown; publisher?: unknown };
			if (typeof packageJson.name === 'string' && typeof packageJson.publisher === 'string') {
				extensions.set(
					`${packageJson.publisher}.${packageJson.name}`.toLowerCase(),
					vscode.Uri.file(extensionPath)
				);
			}
		} catch {
			// Not every built-in extension folder ships a readable package.json.
		}
	}
	return extensions;
}

function isMatchingVscodeVersion(installRoot: string): boolean {
	try {
		const appPackage = JSON.parse(
			fs.readFileSync(path.posix.join(installRoot, 'resources', 'app', 'package.json'), 'utf8')
		) as { version?: unknown };
		return appPackage.version === vscode.version;
	} catch {
		return false;
	}
}

function getWslMountedVscodeInstallCandidates(): string[] {
	const candidates = new Set<string>();
	const addUserInstall = (profilePath: string) => {
		candidates.add(path.join(profilePath, 'AppData', 'Local', 'Programs', 'Microsoft VS Code'));
		candidates.add(path.join(profilePath, 'AppData', 'Local', 'Programs', 'Microsoft VS Code Insiders'));
	};
	for (const windowsPath of [process.env.USERPROFILE, process.env.LOCALAPPDATA]) {
		if (!windowsPath) {
			continue;
		}
		const match = windowsPath.match(/^([a-z]):[\\/](.*)$/i);
		if (match) {
			const mountedPath = path.posix.join('/mnt', match[1].toLowerCase(), ...match[2].split(/[\\/]+/));
			if (windowsPath === process.env.USERPROFILE) {
				addUserInstall(mountedPath);
			} else {
				candidates.add(path.join(mountedPath, 'Programs', 'Microsoft VS Code'));
				candidates.add(path.join(mountedPath, 'Programs', 'Microsoft VS Code Insiders'));
			}
		}
	}
	for (const pathEntry of (process.env.PATH ?? '').split(path.delimiter)) {
		const normalizedEntry = pathEntry.replace(/\\/g, '/').replace(/\/+$/, '');
		if (/^\/mnt\/[a-z]\/.*\/Microsoft VS Code(?: Insiders)?\/bin$/i.test(normalizedEntry)) {
			candidates.add(path.posix.dirname(normalizedEntry));
		}
	}
	if (fs.existsSync('/mnt')) {
		for (const mount of readDirectoryEntries('/mnt')) {
			if (!mount.isDirectory() || !/^[a-z]$/i.test(mount.name)) {
				continue;
			}
			const driveRoot = path.join('/mnt', mount.name);
			candidates.add(path.join(driveRoot, 'Program Files', 'Microsoft VS Code'));
			candidates.add(path.join(driveRoot, 'Program Files', 'Microsoft VS Code Insiders'));
			candidates.add(path.join(driveRoot, 'Program Files (x86)', 'Microsoft VS Code'));
			const usersRoot = path.join(driveRoot, 'Users');
			for (const user of readDirectoryEntries(usersRoot)) {
				if (user.isDirectory()) {
					addUserInstall(path.join(usersRoot, user.name));
				}
			}
		}
	}
	return Array.from(candidates);
}

function readDirectoryEntries(directory: string): fs.Dirent[] {
	try {
		return fs.readdirSync(directory, { withFileTypes: true });
	} catch {
		return [];
	}
}

const WSL_EXTENSION_ASSET_PATH = /(?:^|\/)extensions\/([^/]+)\/(.+)$/;
const HTML_LINK_TAG = /([ \t]*)<link\b[^>]*>/gi;
const HTML_URL_ATTRIBUTE = /(\s(?:href|src)=")([^"]*)(")/gi;
const CSS_URL_REFERENCE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

const FONT_MIME_TYPES: Record<string, string> = {
	'.eot': 'application/vnd.ms-fontobject',
	'.otf': 'font/otf',
	'.ttf': 'font/ttf',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
};

export type WslAssetRewriteOptions = {
	windowsExtensionsRoot?: string;
	assetExists?: (windowsPath: string) => boolean;
	readAsset?: (assetPath: string) => Buffer | undefined;
};

/**
 * Rewrites asset references that point into the remote VS Code server (for example
 * file:///home/<user>/.vscode-server/bin/<commit>/extensions/...) so a browser running on the
 * Windows host can load them: paths are mapped onto the mounted Windows installation, and
 * stylesheets that cannot be mapped are inlined into the document.
 */
export function rewriteWslAssetUrls(html: string, options: WslAssetRewriteOptions = {}): string {
	const assetExists = options.assetExists ?? ((windowsPath: string) => fs.existsSync(windowsPath));
	const readAsset = options.readAsset ?? readFileIfExists;
	const inlineStyles: string[] = [];

	let result = html.replace(HTML_LINK_TAG, (tag: string, indent: string) => {
		const href = getHtmlAttribute(tag, 'href');
		if (!href) {
			return tag;
		}
		const windowsFileUrl = mapWslAssetUrl(href, options.windowsExtensionsRoot, assetExists);
		if (windowsFileUrl) {
			return setHtmlAttribute(tag, 'href', windowsFileUrl);
		}
		const styleContent = readInlineStyleSheet(href, readAsset);
		if (styleContent === undefined) {
			return tag;
		}
		inlineStyles.push(`${indent}<style data-source="${escapeHtmlAttribute(href)}">\n${styleContent}\n${indent}</style>`);
		return '';
	});

	result = result.replace(
		HTML_URL_ATTRIBUTE,
		(match: string, prefix: string, url: string, suffix: string) => {
			const windowsFileUrl = mapWslAssetUrl(url, options.windowsExtensionsRoot, assetExists);
			return windowsFileUrl ? `${prefix}${escapeHtmlAttribute(windowsFileUrl)}${suffix}` : match;
		}
	);

	if (inlineStyles.length === 0) {
		return result;
	}
	const styleBlock = inlineStyles.join('\n\t');
	return result.includes('</head>')
		? result.replace('</head>', `${styleBlock}\n</head>`)
		: `${styleBlock}\n${result}`;
}

function mapWslAssetUrl(
	url: string,
	windowsExtensionsRoot: string | undefined,
	assetExists: (windowsPath: string) => boolean
): string | undefined {
	const wslPath = getWslPathFromUrl(url);
	if (!wslPath) {
		return undefined;
	}
	const mountedFileUrl = getWindowsFileUrlFromWslPath(wslPath);
	if (mountedFileUrl) {
		return mountedFileUrl;
	}
	const extensionAsset = WSL_EXTENSION_ASSET_PATH.exec(wslPath);
	if (extensionAsset && windowsExtensionsRoot) {
		const windowsPath = joinExtensionAssetPath(
			windowsExtensionsRoot,
			extensionAsset[1],
			extensionAsset[2]
		);
		if (assetExists(windowsPath)) {
			const mappedFileUrl = toBrowserFileUrl(windowsPath);
			if (mappedFileUrl) {
				return mappedFileUrl;
			}
		}
	}
	return getNativeBrowserFileUrl(wslPath);
}

function joinExtensionAssetPath(
	extensionsRoot: string,
	extensionName: string,
	assetPath: string
): string {
	const join = /^[a-z]:[\\/]/i.test(extensionsRoot) ? path.win32.join : path.posix.join;
	return join(extensionsRoot, extensionName, assetPath);
}

function toBrowserFileUrl(filePath: string): string | undefined {
	const mountedFileUrl = getWindowsFileUrlFromWslPath(filePath);
	if (mountedFileUrl) {
		return mountedFileUrl;
	}
	return /^[a-z]:[\\/]/i.test(filePath) || filePath.startsWith('\\\\')
		? pathToFileURL(filePath).toString()
		: undefined;
}

/**
 * Resolves paths that are already native to this machine (macOS/Linux installs, WSL mounts), so
 * their URLs stay untouched instead of being inlined. Remote server paths are intentionally not
 * resolved here: a browser on the host cannot open them.
 */
function getNativeBrowserFileUrl(filePath: string): string | undefined {
	if (isWslRemote() || process.platform === 'win32') {
		return undefined;
	}
	return path.isAbsolute(filePath) ? pathToFileURL(filePath).toString() : undefined;
}

function getWslPathFromUrl(url: string): string | undefined {
	if (!/^(?:file|vscode-remote):/i.test(url)) {
		return undefined;
	}
	try {
		return decodeURIComponent(new URL(url).pathname);
	} catch {
		return undefined;
	}
}

function readInlineStyleSheet(
	url: string,
	readAsset: (assetPath: string) => Buffer | undefined
): string | undefined {
	const stylePath = getWslPathFromUrl(url);
	if (!stylePath || !/\.css$/i.test(stylePath)) {
		return undefined;
	}
	const content = readAsset(stylePath);
	if (!content) {
		return undefined;
	}
	return inlineCssAssetReferences(content.toString('utf8'), path.posix.dirname(stylePath), readAsset);
}

function inlineCssAssetReferences(
	css: string,
	styleDirectory: string,
	readAsset: (assetPath: string) => Buffer | undefined
): string {
	return css.replace(CSS_URL_REFERENCE, (match: string, _quote: string, reference: string) => {
		if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(reference)) {
			return match;
		}
		const assetPath = reference.startsWith('/')
			? reference
			: path.posix.join(styleDirectory, reference);
		const content = readAsset(assetPath);
		if (!content) {
			return match;
		}
		return `url("data:${getAssetMimeType(assetPath)};base64,${content.toString('base64')}")`;
	});
}

function getAssetMimeType(assetPath: string): string {
	const extension = path.posix.extname(assetPath).toLowerCase();
	return IMAGE_MIME_TYPES[extension] ?? FONT_MIME_TYPES[extension] ?? 'application/octet-stream';
}

function readFileIfExists(assetPath: string): Buffer | undefined {
	try {
		return fs.readFileSync(assetPath);
	} catch {
		return undefined;
	}
}

function rewriteRemoteAssetUrls(html: string): string {
	return rewriteWslAssetUrls(html, {
		windowsExtensionsRoot: getPreviewAssetExtensionsRoot(),
	});
}

let previewAssetExtensionsRoot: string | undefined | null = null;

/**
 * Returns the `extensions` folder of the VS Code installation that owns the exported preview
 * assets. `vscode.env.appRoot` points at the running installation, which is the Windows one when a
 * Windows VS Code window opened the Markdown file through `\\wsl$`; inside a WSL remote session it
 * points at the server, so the mounted Windows installation is preferred there instead.
 */
export function getPreviewAssetExtensionsRoot(): string | undefined {
	if (previewAssetExtensionsRoot !== null) {
		return previewAssetExtensionsRoot;
	}
	previewAssetExtensionsRoot = findPreviewAssetExtensionsRoot();
	return previewAssetExtensionsRoot;
}

function findPreviewAssetExtensionsRoot(): string | undefined {
	if (!isWslRemote() && vscode.env.appRoot) {
		const extensionsRoot = path.join(vscode.env.appRoot, 'extensions');
		if (fs.existsSync(extensionsRoot)) {
			return extensionsRoot;
		}
	}
	return getWslMountedVscodeInstall()?.extensionsRoot;
}

function isExternalUri(value: string): boolean {
	return /^(https?|data):/i.test(value);
}

function isUriString(value: string): boolean {
	return /^[a-z][a-z0-9+.-]*:/i.test(value);
}

/**
 * Retrieves the current color theme of the VS Code editor as a string identifier.
 *
 * @returns {string} The string identifier of the current color theme type
 */
function getColorTheme(): string {
	const colorThemeKind = vscode.window.activeColorTheme.kind;
	let themeId: string;

	switch (colorThemeKind) {
		case vscode.ColorThemeKind.Dark:
			themeId = 'vscode-dark';
			break;
		case vscode.ColorThemeKind.Light:
			themeId = 'vscode-light';
			break;
		case vscode.ColorThemeKind.HighContrast:
			themeId = 'vscode-high-contrast';
			break;
		case vscode.ColorThemeKind.HighContrastLight:
			themeId = 'vscode-high-contrast-light';
			break;
		default:
			themeId = 'vscode-dark'; // fallback
	}
	return themeId;
}

/**
 * Appends the current color theme id to the class attribute of the <body> tag.
 * @param html The HTML document as a string.
 * @returns The modified HTML string.
 */
function appendThemeClass(html: string): string {
	const themeId = getColorTheme();
	return html.replace(
		/<body([^>]*)class=["']([^"']*)["']/i,
		(_match, before, classValue) => {
			// Avoid duplicate themeId
			const classes = classValue.split(/\s+/);
			if (!classes.includes(themeId)) {
				classes.push(themeId);
			}
			return `<body${before}class="${classes.join(' ')}"`;
		}
	);
}

type ActiveExport = {
	cancellation: vscode.CancellationTokenSource;
	done: Promise<void>;
};

// track currently active export so we don't run two exports at once
let activeExport: ActiveExport | undefined = undefined;

export async function activate(context: vscode.ExtensionContext) {
	// Ensure the export button is hidden until we obtain a valid preview provider
	// this avoids the condition where the button is visible but doesn't work when a 
	// preview window is already open at the time the extension is installed or enabled
	void vscode.commands.executeCommand('setContext', CONTEXT_HAS_PROVIDER, false);

	// Registered exactly once per activation: registering it per export leaked the command and
	// left the status bar cancel button pointing at a stale token source.
	context.subscriptions.push(
		vscode.commands.registerCommand(CMD_CANCEL_PREVIEW, () => {
			if (activeExport === undefined) {
				void vscode.window.showInformationMessage('No preview export is running.');
				return;
			}
			activeExport.cancellation.cancel();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand(CMD_EXPORT_PREVIEW, async () => {
			// If an export is already active, offer to cancel it or abort starting a new one
			if (activeExport !== undefined) {
				const choice = await vscode.window.showInformationMessage(
					'Another export is already in progress.',
					{ modal: false },
					'Cancel and start new'
				);
				if (choice !== 'Cancel and start new') {
					return; // abort starting a new export
				}
				// Cancel the previous export and wait until it released its state, otherwise both
				// tasks could write output files and fight over the status bar item.
				const previousExport = activeExport;
				previousExport.cancellation.cancel();
				await previousExport.done;
			}

			const cancellationTokenSource = new vscode.CancellationTokenSource();
			const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
			statusBarItem.text = STATUS_TEXT_EXPORTING;
			statusBarItem.command = CMD_CANCEL_PREVIEW;
			statusBarItem.show();

			let resolveDone: () => void = () => undefined;
			const done = new Promise<void>((resolve) => {
				resolveDone = resolve;
			});
			const currentExport: ActiveExport = { cancellation: cancellationTokenSource, done };
			activeExport = currentExport;

			// The Markdown renderer does not always observe the cancellation token, so the command
			// must also be able to finish (and release the export slot) as soon as the user cancels.
			const renderPromise = markdownHelper.render(cancellationTokenSource.token);
			renderPromise.catch(() => undefined);
			const cancelled = new Promise<void>((resolve) => {
				cancellationTokenSource.token.onCancellationRequested(() => resolve());
			});

			try {
				await Promise.race([renderPromise, cancelled]);
			} catch (error) {
				if (cancellationTokenSource.token.isCancellationRequested) {
					console.log('Operation was cancelled by user');
				} else {
					console.error('Error in preview generation:', error);
					void vscode.window.showErrorMessage(
						`Failed to generate preview: ${getErrorMessage(error)}`
					);
				}
			} finally {
				// Every path (success, cancellation, exception) must release the shared state
				statusBarItem.hide();
				statusBarItem.dispose();
				cancellationTokenSource.dispose();
				if (activeExport === currentExport) {
					activeExport = undefined;
				}
				resolveDone();
			}
		})
	);

	// Register the markdown-it plugin
	return {
		extendMarkdownIt(md: MarkdownIt): MarkdownIt {
			//bind the original render method so that we can get references to the
			//preview provider and the current document whenever the preview refreshes
			//we aren't actually rendering the preview here, it's jsut a lifecycle event
			//that we can use
			const renderer = md.renderer.render.bind(md.renderer);

			md.renderer.render = (...args) => {
				// update the cached preview provider
				markdownHelper.update(args);
				// pass the call on to the original render method
				return renderer(...args) as string;
			};
			return md;
		},
	};
}

export function deactivate(): void {
	// Never leave a cancelled export behind when the extension host goes away
	activeExport?.cancellation.cancel();
	activeExport = undefined;
}
