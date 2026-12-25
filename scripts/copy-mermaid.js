'use strict';

// Copies the self-contained Mermaid bundle out of node_modules into media/ so that it ships with
// the extension (and is inlined into exports) without bundling the whole mermaid package.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js');
const targetDirectory = path.join(root, 'media');
const target = path.join(targetDirectory, 'mermaid.min.js');

if (!fs.existsSync(source)) {
    console.warn(
        `[copy-mermaid] ${path.relative(root, source)} not found; run "npm install" to enable Mermaid support in exports.`
    );
    process.exit(0);
}

// The source map is not shipped, so drop the reference to keep the inlined script clean
const bundle = fs
    .readFileSync(source, 'utf8')
    .replace(/\n?\/\/# sourceMappingURL=[^\n]*\s*$/, '\n');

fs.mkdirSync(targetDirectory, { recursive: true });

// Rewriting an identical 5 MB file on every build invalidates on-access virus scanners and makes
// the next read of the bundle take seconds, so only touch the target when it actually changes.
if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === bundle) {
    console.log(`[copy-mermaid] ${path.relative(root, target)} is up to date`);
    process.exit(0);
}

fs.writeFileSync(target, bundle, 'utf8');
console.log(
    `[copy-mermaid] wrote ${path.relative(root, target)} (${(bundle.length / 1024 / 1024).toFixed(2)} MB)`
);
