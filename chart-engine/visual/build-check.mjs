// After `npm run build`: the built module loads outside a browser and exports what src/index.ts does.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { engineDir } from './build.mjs';

const lib = join(engineDir, 'dist', 'lib');
const failures = [];
for (const file of ['index.js', 'index.js.map', 'index.d.ts'])
  if (!existsSync(join(lib, file))) failures.push(`missing ${file}`);
const built = await import(join(lib, 'index.js'));
// Value exports of the source entry (types leave nothing at runtime).
const source = readFileSync(join(engineDir, 'src', 'index.ts'), 'utf8');
const names = [...source.matchAll(/export\s*\{([^}]*)\}/g)]
  .flatMap((m) => m[1].split(','))
  .map((s) => s.trim())
  .filter((s) => s && !s.startsWith('type '))
  .map((s) => s.split(/\s+as\s+/).pop());
const missing = names.filter((n) => !(n in built));
if (missing.length) failures.push(`not exported by the build: ${missing.join(', ')}`);
if (failures.length) {
  for (const f of failures) console.error(' -', f);
  process.exit(1);
}
console.log(`dist/lib: ${Object.keys(built).length} exports, declarations present`);
