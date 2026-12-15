// Static builds of the demo page: of the working tree, or of the sources at a git ref.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const engineDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(engineDir, 'dist', 'visual');

function build(root, name) {
  const dist = join(out, name);
  execFileSync(
    'npx',
    ['vite', 'build', root, '--outDir', dist, '--emptyOutDir', '--base', './', '--logLevel', 'error'],
    { cwd: engineDir, stdio: 'inherit' },
  );
  return dist;
}

export const buildWorkingTree = () => build(join(engineDir, 'demo'), 'head');

/** The demo as it was at `ref`. Its sources are unpacked under dist/, so they resolve this checkout's packages. */
export function buildRef(ref) {
  const source = join(out, 'ref-src');
  rmSync(source, { recursive: true, force: true });
  mkdirSync(source, { recursive: true });
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: engineDir, encoding: 'utf8' }).trim();
  const archive = execFileSync('git', ['archive', ref, 'chart-engine/src', 'chart-engine/demo'], {
    cwd: repo,
    maxBuffer: 256 * 1024 * 1024,
  });
  execFileSync('tar', ['-x', '-C', source, '--strip-components=1'], { input: archive });
  return build(join(source, 'demo'), 'ref');
}
