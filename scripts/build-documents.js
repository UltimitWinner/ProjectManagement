import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = path.join(projectRoot, 'node_modules', 'esbuild', 'bin', 'esbuild');

execFileSync(process.execPath, [esbuild,
  'public/documents-app.js', '--bundle', '--format=esm', '--splitting', '--minify', '--define:global=globalThis',
  '--outdir=public', '--entry-names=documents.bundle', '--chunk-names=chunks/[name]-[hash]',
  '--asset-names=fonts/[name]-[hash]', '--loader:.woff2=file', '--loader:.woff=file', '--loader:.ttf=file'
], { cwd: projectRoot, stdio: 'inherit' });

// Isolate KaTeX CSS in its own output so the browser can request it on first document open.
execFileSync(process.execPath, [esbuild,
  'src/documents-math.js', '--bundle', '--format=esm', '--minify', '--outfile=public/documents-math.js',
  '--asset-names=fonts/[name]-[hash]', '--loader:.woff2=file', '--loader:.woff=file', '--loader:.ttf=file'
], { cwd: projectRoot, stdio: 'inherit' });

// The JS entry only exists to let esbuild emit the stylesheet; the page loads the CSS directly.
await Promise.all([
  rm(path.join(projectRoot, 'public', 'documents-math.js'), { force: true }),
  rm(path.join(projectRoot, 'public', 'documents.bundle.css'), { force: true })
]);
