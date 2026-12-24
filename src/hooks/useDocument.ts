"use client";

import { useCallback, useRef, useState } from "react";
import type {
  CleanOptions,
  DocKind,
  DocumentResult,
  Finding,
  Placeholders,
} from "@/lib/documents";
import type { DocumentErrorCode } from "@/lib/documents/package";
import type { Rule } from "@/lib/types";

type DocumentsModule = typeof import("@/lib/documents");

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
 * The parsing code (and fflate) loads on first use, so the text mode stays light.
 */
export function useDocument() {
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [error, setError] = useState<DocumentErrorCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<CleanOptions>(DEFAULT_OPTIONS);
  const [processed, setProcessed] = useState<ProcessedDocument | null>(null);
  const moduleRef = useRef<Promise<DocumentsModule> | null>(null);

  const load = useCallback(() => {
    moduleRef.current ??= import("@/lib/documents");
    return moduleRef.current;
  }, []);

  const fail = useCallback(async (caught: unknown) => {
    const docs = await load();
    setError(caught instanceof docs.DocumentError ? caught.code : "corrupt");
  }, [load]);

  const open = useCallback(
    async (picked: File) => {
      setBusy(true);
      setError(null);
      setProcessed(null);
      setFile(null);
      try {
        const docs = await load();
        const bytes = new Uint8Array(await picked.arrayBuffer());
        const kind = docs.detectKind(picked.name, bytes);
        const findings = docs.inspectDocument(kind, bytes);
        setFile({ name: picked.name, size: picked.size, kind, bytes, findings });
      } catch (caught) {
        await fail(caught);
      } finally {
        setBusy(false);
      }
    },
    [load, fail],
  );

  const close = useCallback(() => {
    setFile(null);
    setProcessed(null);
    setError(null);
  }, []);

  const process = useCallback(
    async (rules: Rule[], cleaning: CleanOptions, placeholders: Placeholders) => {
      if (!file) return;
      setBusy(true);
      setError(null);
      // Let the "Processing…" status paint before the main thread is busy.
      await new Promise((resolve) => setTimeout(resolve, 20));
      try {
        const docs = await load();
        const result = docs.processDocument(file.kind, file.bytes, file.name, rules, cleaning, placeholders);
        setProcessed({ result, file, rules, options: cleaning });
      } catch (caught) {
        await fail(caught);
      } finally {
        setBusy(false);
      }
    },
    [file, load, fail],
  );

  return { file, error, busy, options, setOptions, processed, open, close, process };
}

/** Hands the bytes to the browser as a download; nothing leaves the machine. */
export function download(result: DocumentResult): void {
  const blob = new Blob([result.bytes as Uint8Array<ArrayBuffer>], { type: result.mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = result.fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoked once the browser has had time to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
