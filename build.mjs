/**
 * Build script.
 *
 * MV3 content scripts are loaded as CLASSIC scripts, not modules, so the
 * `import` statements in content.js would be a syntax error at runtime. esbuild
 * bundles the content script and its imports into one IIFE. The service worker
 * is declared `"type": "module"` in the manifest, so it needs no bundling.
 *
 * Output goes to extension/dist/ so the source tree stays readable and the
 * loadable extension is unambiguous.
 */

import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, 'extension');
const out = path.join(src, 'dist');

await mkdir(out, { recursive: true });

const result = await build({
  entryPoints: [path.join(src, 'src/content/content.js')],
  bundle: true,
  format: 'iife',
  target: 'chrome116',
  outfile: path.join(out, 'content.js'),
  minify: process.argv.includes('--minify'),
  sourcemap: process.argv.includes('--sourcemap') ? 'inline' : false,
  legalComments: 'none',
  // A content script shares the page's global scope; leaking module state into
  // it is how extensions break host pages. An IIFE keeps everything contained.
  logLevel: 'info',
});

// esbuild only populates outputFiles when `write: false`; with `outfile` set it
// writes directly and returns an empty array. Read the file back for the size.
const { stat } = await import('node:fs/promises');
const bytes = (await stat(path.join(out, 'content.js'))).size;
console.log(`content.js  ${(bytes / 1024).toFixed(1)} kB`);

await writeFile(
  path.join(out, 'BUILD.txt'),
  `built ${new Date().toISOString()}\ncontent.js ${bytes} bytes\n`,
  'utf8'
);
