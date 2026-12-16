/**
 * bathy-compute — indicator computation for the Bathy chart engine.
 *
 * Built-in indicators ship as a WebAssembly module implementing the ABI in
 * `abi.ts`; community modules implement the same ABI and load through the same
 * client, worker and validation.
 */
export * from './abi';
export * from './params';
export * from './protocol';
export { ComputeClient, type ComputeClientOptions, type ModuleSource, type WorkerLike } from './client';
export {
  capMemory,
  ComputeError,
  ComputeModule,
  DEFAULT_LIMITS,
  MAX_BARS,
  missingInputs,
  tailStart,
  type ComputeLimits,
  type InputColumns,
} from './module';

export { BUILTIN_META, BUILTIN_MODULE, knownIndicator } from './builtin';
export { builtinModuleUrl, createComputeWorker } from './runtime';
