/// <reference lib="webworker" />
import { createHandler, type WorkerRequest } from './protocol';

// Compute worker: hosts built-in and (later) community modules away from the UI thread.
// Messages are handled strictly in order, so a compute never overtakes the load of its module.
// A failure answers that one request and never stalls the queue for the ones after it.
const handle = createHandler();
const scope = self as unknown as DedicatedWorkerGlobalScope;
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  queue = queue
    .then(() => handle(request))
    .then(({ response, transfer }) => scope.postMessage(response, transfer))
    .catch((error: unknown) => {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      console.error('chart-compute worker:', message);
      scope.postMessage({ id: request.id, ok: false, error: message });
    });
};
