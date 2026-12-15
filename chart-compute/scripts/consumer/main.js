// A page that uses the built package the way an app does: bundled, worker and WASM as assets.
import { BUILTIN_MODULE, builtinModuleUrl, ComputeClient, createComputeWorker } from '../../lib/ts/runtime.js';

const out = document.getElementById('out');
try {
  const client = new ComputeClient({ createWorker: createComputeWorker });
  await client.loadModule(BUILTIN_MODULE, { url: builtinModuleUrl() });
  const len = 50;
  const columns = new Float64Array(6 * len);
  for (let i = 0; i < len; i++) {
    columns[i] = i * 60_000_000;
    for (let c = 1; c <= 4; c++) columns[c * len + i] = 100 + i;
    columns[5 * len + i] = 1;
  }
  const [result] = await client.compute(columns, len, [
    { key: 'sma', scriptId: 'builtin:sma', params: { length: 10 } },
  ]);
  out.textContent = 'error' in result ? `error: ${result.error}` : `sma ${result.outputs[0].at(-1)}`;
} catch (e) {
  out.textContent = `error: ${e?.message ?? e}`;
}
