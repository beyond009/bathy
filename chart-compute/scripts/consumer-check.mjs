// `npm run build` last step: bundle scripts/consumer (an app importing lib/) with Vite and check that the
// worker became its own chunk and the WebAssembly module an asset. scripts/consumer can also be opened in a
// browser (`npx vite preview --outDir lib-consumer`): it prints the last SMA value, 144.5.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'lib-consumer');
execFileSync(
  'npx',
  ['vite', 'build', 'scripts/consumer', '--outDir', out, '--emptyOutDir', '--base', './', '--logLevel', 'error'],
  {
    cwd: root,
    stdio: 'inherit',
  },
);
const assets = readdirSync(join(out, 'assets'));
const failures = [];
if (!assets.some((f) => /^worker-.*\.js$/.test(f))) failures.push('no worker chunk');
if (!assets.some((f) => f.endsWith('.wasm'))) failures.push('no .wasm asset');
if (failures.length) throw new Error(`consumer build: ${failures.join(', ')} in ${assets.join(', ')}`);
console.log(`consumer build: ${assets.join(', ')}`);
