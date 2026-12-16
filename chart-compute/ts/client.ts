import type { ModuleMeta } from './abi';
import type { ComputeLimits, InputColumns } from './module';
import type { ComputeJob, JobResult, WorkerRequest, WorkerResponse } from './protocol';

/** What the client needs of a worker: a `Worker`, or a stand-in (tests, other runtimes). */
export type WorkerLike = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
};
/** Where a module's WebAssembly comes from: a URL to fetch, or the bytes. */
export type ModuleSource = { url: string } | { bytes: ArrayBuffer };

export type ComputeClientOptions = {
  createWorker: () => WorkerLike;
  /** A compute that runs longer is abandoned and the worker restarted (guards against runaway scripts). */
  timeoutMs?: number;
  /** Budget for loading a module, which includes starting the worker (slow on a cold, busy machine). */
  loadTimeoutMs?: number;
  /** Size and memory limits for every module this client loads (default `DEFAULT_LIMITS`). */
  limits?: Partial<ComputeLimits>;
};

/**
 * Main-thread handle on the compute worker. Loaded modules are remembered so a
 * worker restarted after a timeout comes back with the same modules.
 */
export class ComputeClient {
  private worker: WorkerLike | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly sources = new Map<string, ModuleSource>();
  private readonly metas = new Map<string, Promise<ModuleMeta>>();
  private readonly timeoutMs: number;
  private readonly loadTimeoutMs: number;

  constructor(private readonly options: ComputeClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.loadTimeoutMs = options.loadTimeoutMs ?? 60_000;
  }

  /** Load (once) a module under `moduleId`; resolves with its validated meta. */
  loadModule(moduleId: string, source: ModuleSource): Promise<ModuleMeta> {
    let meta = this.metas.get(moduleId);
    if (!meta) {
      this.sources.set(moduleId, source);
      meta = this.send({ type: 'load', id: 0, moduleId, source, limits: this.options.limits }, this.loadTimeoutMs).then(
        (r) => {
          if (!r.ok || !('meta' in r)) throw new Error(r.ok ? 'unexpected response' : r.error);
          return r.meta;
        },
      );
      meta.catch(() => {
        this.metas.delete(moduleId);
        this.sources.delete(moduleId);
      });
      this.metas.set(moduleId, meta);
    }
    return meta;
  }

  /** Evaluate jobs over the given columns (see {@link InputColumns}); each job reads the inputs it declares. */
  async compute(columns: InputColumns, len: number, jobs: ComputeJob[]): Promise<JobResult[]> {
    if (!jobs.length) return [];
    const response = await this.send({ type: 'compute', id: 0, columns, len, jobs }, this.timeoutMs);
    if (!response.ok || !('results' in response)) throw new Error(response.ok ? 'unexpected response' : response.error);
    return response.results;
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('compute client disposed'));
    }
    this.pending.clear();
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker;
    const worker = this.options.createWorker();
    worker.onmessage = (event) => {
      const entry = this.pending.get(event.data.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(event.data.id);
      entry.resolve(event.data);
    };
    this.worker = worker;
    // A fresh worker (first start or after a timeout) gets every known module again.
    for (const [moduleId, source] of this.sources)
      if (this.metas.has(moduleId))
        this.post({ type: 'load', id: this.nextId++, moduleId, source, limits: this.options.limits });
    return worker;
  }

  private post(request: WorkerRequest) {
    this.ensureWorker().postMessage(request);
  }

  private send(request: WorkerRequest, timeoutMs: number): Promise<WorkerResponse> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Abandon the stuck worker; queued calls fail and the next call starts a fresh one.
        worker.terminate();
        if (this.worker === worker) this.worker = null;
        for (const [other, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('compute worker restarted'));
          this.pending.delete(other);
        }
        reject(new Error(`${request.type} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ ...request, id });
    });
  }
}
