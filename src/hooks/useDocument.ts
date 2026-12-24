"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CleanOptions, DocKind, DocumentResult, Finding, Placeholders } from "@/lib/documents";
import { MAX_BYTES } from "@/lib/documents/formats";
import type { DocumentFailure } from "@/lib/documents/protocol";
import type { Rule } from "@/lib/types";
import { DocumentFailed, openInWorker, processInWorker, startDocumentWorker } from "./documentWorker";

export type LoadedFile = {
  name: string;
  size: number;
  kind: DocKind;
  bytes: Uint8Array;
  findings: Finding[];
};

export type ProcessedDocument = {
  result: DocumentResult;
  /** What it was computed from, to tell when it no longer matches the screen. */
  file: LoadedFile;
  rules: Rule[];
  options: CleanOptions;
};

/**
 * Invisible to whoever reads the document, plain text to whoever opens the
 * file: removed unless asked otherwise. Visible content (pictures, comments,
 * formulas) stays until the user decides.
 */
export const DEFAULT_OPTIONS: CleanOptions = {
  removeImages: false,
  removeMetadata: true,
  removeComments: false,
  acceptRevisions: true,
  removeHiddenText: true,
  removeEmbedded: false,
  flattenFormulas: false,
};

/** The options that mean something for each kind of file, in display order. */
export const OPTIONS_BY_KIND: Record<DocKind, (keyof CleanOptions)[]> = {
  docx: ["removeMetadata", "acceptRevisions", "removeHiddenText", "removeComments", "removeImages", "removeEmbedded"],
  xlsx: ["removeMetadata", "removeComments", "removeImages", "removeEmbedded", "flattenFormulas"],
  csv: [],
  text: [],
};

/**
 * The document being processed. Its bytes and the result live in this state
 * only: nothing reaches storage, and closing the file or reloading drops both.
 * The work itself happens in a worker (see documentWorker.ts), started once the
 * page is idle: from then on, documents work without a network too.
 */
export function useDocument() {
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [error, setError] = useState<DocumentFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<CleanOptions>(DEFAULT_OPTIONS);
  const [processed, setProcessed] = useState<ProcessedDocument | null>(null);
  // Only the last thing asked for may change what is on screen.
  const latest = useRef(0);

  useEffect(() => {
    // Safari has no requestIdleCallback.
    const start = () => void startDocumentWorker();
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(start, 1500);
      return () => window.clearTimeout(timer);
    }
    const handle = window.requestIdleCallback(start, { timeout: 5000 });
    return () => window.cancelIdleCallback(handle);
  }, []);

  /** Runs a task, unless something else is asked for before it ends. */
  const run = useCallback(async <T,>(task: () => Promise<T>): Promise<T | null> => {
    const turn = ++latest.current;
    setBusy(true);
    setError(null);
    try {
      const value = await task();
      return turn === latest.current ? value : null;
    } catch (caught) {
      if (turn === latest.current) setError(caught instanceof DocumentFailed ? caught.code : "failed");
      return null;
    } finally {
      if (turn === latest.current) setBusy(false);
    }
  }, []);

  const open = useCallback(
    async (picked: File) => {
      setProcessed(null);
      setFile(null);
      const loaded = await run(async (): Promise<LoadedFile> => {
        if (picked.size > MAX_BYTES) throw new DocumentFailed("tooBig");
        const bytes = new Uint8Array(await picked.arrayBuffer());
        const opened = await openInWorker({ name: picked.name, bytes });
        return { name: picked.name, size: picked.size, bytes, ...opened };
      });
      if (loaded) setFile(loaded);
    },
    [run],
  );

  const close = useCallback(() => {
    latest.current += 1;
    setBusy(false);
    setFile(null);
    setProcessed(null);
    setError(null);
  }, []);

  const process = useCallback(
    async (
      rules: Rule[],
      cleaning: CleanOptions,
      placeholders: Placeholders,
      restoring: boolean,
    ): Promise<DocumentResult | null> => {
      if (!file) return null;
      const { kind, name, bytes } = file;
      const result = await run(() =>
        processInWorker({ kind, name, bytes, rules, options: cleaning, placeholders, restoring }),
      );
      if (result) setProcessed({ result, file, rules, options: cleaning });
      return result;
    },
    [file, run],
  );

  return { file, error, busy, options, setOptions, processed, open, close, process };
}

/** Hands a file to the browser as a download; nothing leaves the machine. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoked once the browser has had time to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function download(result: DocumentResult): void {
  saveFile(new Blob([result.bytes as Uint8Array<ArrayBuffer>], { type: result.mime }), result.fileName);
}
