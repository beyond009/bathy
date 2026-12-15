// After `tsc -p tsconfig.build.json`: make lib/ a complete, self-contained copy of the package.
// lib/ts/*.js keep the source layout, so `new URL('../dist/chart_compute.wasm', import.meta.url)` in
// lib/ts/runtime.js finds lib/dist/chart_compute.wasm; the worker URL is renamed from .ts to .js.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lib = join(root, 'lib');
copyFileSync(join(root, 'dist', 'chart_compute.wasm'), join(lib, 'dist', 'chart_compute.wasm'));
const runtime = join(lib, 'ts', 'runtime.js');
const source = readFileSync(runtime, 'utf8');
if (!source.includes("new URL('./worker.ts', import.meta.url)"))
  throw new Error('build-lib: worker URL not found in runtime.js');
writeFileSync(
  runtime,
  source.replace("new URL('./worker.ts', import.meta.url)", "new URL('./worker.js', import.meta.url)"),
);
for (const file of [
  'ts/index.js',
  'ts/index.d.ts',
  'ts/runtime.js',
  'ts/runtime.d.ts',
  'ts/worker.js',
  'dist/builtin-meta.js',
  'dist/chart_compute.wasm',
])
  if (!existsSync(join(lib, file))) throw new Error(`build-lib: missing lib/${file}`);
console.log('lib/: modules, declarations, worker and WebAssembly module in place');
