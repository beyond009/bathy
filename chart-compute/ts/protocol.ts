import type { ModuleMeta } from './abi';
import { ComputeModule, type ComputeLimits, type InputColumns } from './module';
import type { ParamValues } from './params';

/**
 * One indicator to evaluate: `scriptId` is `<moduleId>:<indicatorId>`, e.g. `builtin:rsi`.
 * With `from`, only the values of bars `from`.. are computed and returned (see `ComputeModule.compute`).
 */
export type ComputeJob = { key: string; scriptId: string; params?: ParamValues; from?: number };
export type JobResult = { key: string; outputs: Float64Array[] } | { key: string; error: string };

export type WorkerRequest =
  | {
      type: 'load';
      id: number;
      moduleId: string;
      source: { url: string } | { bytes: ArrayBuffer };
      limits?: Partial<ComputeLimits>;
    }
  | { type: 'compute'; id: number; columns: InputColumns; len: number; jobs: ComputeJob[] };
export type WorkerResponse =
  | { id: number; ok: true; meta: ModuleMeta }
  | { id: number; ok: true; results: JobResult[] }
  | { id: number; ok: false; error: string };

export function splitScriptId(scriptId: string): { moduleId: string; indicatorId: string } | null {
  const at = scriptId.indexOf(':');
  return at > 0 && at < scriptId.length - 1
    ? { moduleId: scriptId.slice(0, at), indicatorId: scriptId.slice(at + 1) }
    : null;
}

/**
 * Worker-side message handling, separate from `worker.ts` so it runs in tests
 * without a Worker. Each job fails on its own: one bad indicator never blocks others.
 */
export function createHandler(
  fetchBytes: (url: string) => Promise<ArrayBuffer> = async (url) => (await fetch(url)).arrayBuffer(),
) {
  const modules = new Map<string, ComputeModule>();
  return async (request: WorkerRequest): Promise<{ response: WorkerResponse; transfer: Transferable[] }> => {
    try {
      if (request.type === 'load') {
        const bytes = 'bytes' in request.source ? request.source.bytes : await fetchBytes(request.source.url);
        const module = await ComputeModule.load(bytes, request.limits);
        modules.set(request.moduleId, module);
        return { response: { id: request.id, ok: true, meta: module.meta }, transfer: [] };
      }
      const transfer: Transferable[] = [];
      const results = request.jobs.map((job): JobResult => {
        const ref = splitScriptId(job.scriptId);
        const module = ref && modules.get(ref.moduleId);
        if (!ref || !module) return { key: job.key, error: `module for ${job.scriptId} is not loaded` };
        try {
          const outputs = module.compute(ref.indicatorId, job.params, request.columns, request.len, {
            from: job.from,
          });
          for (const output of outputs) transfer.push(output.buffer);
          return { key: job.key, outputs };
        } catch (error) {
          return { key: job.key, error: error instanceof Error ? error.message : String(error) };
        }
      });
      return { response: { id: request.id, ok: true, results }, transfer };
    } catch (error) {
      return {
        response: { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) },
        transfer: [],
      };
    }
  };
}
