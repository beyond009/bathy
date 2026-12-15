/**
 * Main-thread runtime: the worker client and module URLs. A separate entry so apps
 * can load it on demand (only when a chart has script studies).
 */
export { ComputeClient, type ComputeClientOptions } from './client';
export { BUILTIN_MODULE } from './builtin';
/** URL of the built-in module, emitted as an asset by the bundler. */
export const builtinModuleUrl = () => new URL('../dist/chart_compute.wasm', import.meta.url).href;
/** A dedicated module worker hosting the compute runtime. */
export const createComputeWorker = () =>
  new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'chart-compute' });
