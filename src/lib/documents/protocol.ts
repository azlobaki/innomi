import type { Rule } from "../types.ts";
import type { CleanOptions, DocKind, DocumentResult, Finding, Placeholders } from "./index.ts";
import type { DocumentErrorCode } from "./package.ts";

/** Everything that may stop a document, seen from the page. */
export type DocumentFailure =
  | DocumentErrorCode
  /** The document code could not be loaded. */
  | "unavailable"
  /** It stopped on something it did not expect. */
  | "failed";

export type Opened = { kind: DocKind; findings: Finding[] };

export type OpenRequest = { type: "open"; name: string; bytes: Uint8Array };
export type ProcessRequest = {
  type: "process";
  kind: DocKind;
  name: string;
  bytes: Uint8Array;
  rules: Rule[];
  options: CleanOptions;
  placeholders: Placeholders;
  restoring: boolean;
};

export type Request = (OpenRequest | ProcessRequest) & { id: number };
export type Reply = { id: number; value: Opened | DocumentResult } | { id: number; error: DocumentFailure };
