import type { DocumentResult } from "@/lib/documents";
import type { DocumentFailure, OpenRequest, Opened, ProcessRequest, Reply } from "@/lib/documents/protocol";

export class DocumentFailed extends Error {
  readonly code: DocumentFailure;

  constructor(code: DocumentFailure) {
    super(code);
    this.code = code;
  }
}

type Waiting = { ok: (value: never) => void; fail: (error: DocumentFailed) => void };

let worker: Worker | null = null;
let answered = false;
let lastId = 0;
const waiting = new Map<number, Waiting>();

/** Starts the worker, which loads the document code; harmless when it runs already. */
export function startDocumentWorker(): Worker {
  if (worker) return worker;
  const started = new Worker(new URL("../lib/documents/worker.ts", import.meta.url), { type: "module" });
  answered = false;
  started.onmessage = ({ data }: MessageEvent<Reply>) => {
    answered = true;
    const request = waiting.get(data.id);
    waiting.delete(data.id);
    if ("error" in data) request?.fail(new DocumentFailed(data.error));
    else request?.ok(data.value as never);
  };
  started.onerror = (event) => {
    event.preventDefault();
    // Never loaded, or stopped halfway: the next request starts a new one.
    started.terminate();
    if (worker === started) worker = null;
    for (const request of waiting.values()) request.fail(new DocumentFailed(answered ? "failed" : "unavailable"));
    waiting.clear();
  };
  worker = started;
  return started;
}

function ask<T>(request: OpenRequest | ProcessRequest): Promise<T> {
  return new Promise<T>((ok, fail) => {
    const id = ++lastId;
    waiting.set(id, { ok: ok as (value: never) => void, fail });
    startDocumentWorker().postMessage({ ...request, id });
  });
}

export const openInWorker = (request: Omit<OpenRequest, "type">) => ask<Opened>({ type: "open", ...request });
export const processInWorker = (request: Omit<ProcessRequest, "type">) =>
  ask<DocumentResult>({ type: "process", ...request });
