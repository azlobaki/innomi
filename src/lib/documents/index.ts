import type { Rule } from "../types.ts";
import { TEXT_EXTENSIONS } from "./formats.ts";
import { NO_CLEANING, finding, type CleanOptions, type Finding, type Placeholders } from "./common.ts";
import { docxText, inspectDocx, processDocx } from "./docx.ts";
import { DocumentError, OfficePackage } from "./package.ts";
import { decodeText, detectSeparator, encodeText } from "./plain.ts";
import { newTally, rewriteValue } from "./rewrite.ts";
import { inspectXlsx, processXlsx, xlsxText } from "./xlsx.ts";

export { DocumentError, NO_CLEANING };
export type { CleanOptions, Finding, Placeholders };
export type { FindingId } from "./common.ts";

export type DocKind = "text" | "csv" | "docx" | "xlsx";

/** Past this, a browser tab struggles to hold the file, its parts and the result. */
export const MAX_BYTES = 100 * 1024 * 1024;

/** Characters past which the preview stops: the downloaded file is always whole. */
export const PREVIEW_LIMIT = 200_000;


const MIME: Record<DocKind, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  text: "text/plain",
};

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b;
/** The OLE container of .doc, .xls, and of any password-protected Office file. */
const isOle = (bytes: Uint8Array) => bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;

export function detectKind(name: string, bytes: Uint8Array): DocKind {
  if (bytes.length > MAX_BYTES) throw new DocumentError("tooBig");
  const ext = extension(name);
  if (isOle(bytes) || ["doc", "xls", "ppt", "docm", "xlsm", "xlsb"].includes(ext)) {
    throw new DocumentError("legacy");
  }
  if (ext === "docx" || ext === "xlsx") {
    if (!isZip(bytes)) throw new DocumentError("corrupt");
    return ext;
  }
  if (ext === "csv" || ext === "tsv") return "csv";
  if (TEXT_EXTENSIONS.includes(ext)) return "text";
  throw new DocumentError("unsupported");
}

function openPackage(bytes: Uint8Array, kind: "docx" | "xlsx"): OfficePackage {
  const pkg = OfficePackage.open(bytes);
  const main = kind === "docx" ? "word/document.xml" : "xl/workbook.xml";
  if (!pkg.has(main)) throw new DocumentError("corrupt");
  return pkg;
}

/** What the file holds besides its visible text, so the user can choose what to strip. */
export function inspectDocument(kind: DocKind, bytes: Uint8Array): Finding[] {
  if (kind === "docx") return inspectDocx(openPackage(bytes, kind));
  if (kind === "xlsx") return inspectXlsx(openPackage(bytes, kind));
  return [];
}

export type DocumentResult = {
  bytes: Uint8Array;
  fileName: string;
  mime: string;
  counts: Record<string, number>;
  total: number;
  /** The result as plain text, cut at PREVIEW_LIMIT. */
  preview: string;
  previewTruncated: boolean;
  /** Problems with the output itself, such as a marker that breaks CSV columns. */
  warnings: Finding[];
};

/** Characters a file name may not hold on Windows, macOS or Linux. */
const UNSAFE_NAME = /[<>:"/\\|?*\u0000-\u001f]/g;

/**
 * "Contrat Dupont.docx" would hand the name to whoever gets the file: the
 * rules apply to the file name too.
 */
export function outputName(name: string, rules: Rule[]): string {
  const dot = name.lastIndexOf(".");
  // Restoring "x.innomi.docx" gives back "x.innomi.docx", not "x.innomi.innomi.docx".
  const base = (dot > 0 ? name.slice(0, dot) : name).replace(/\.innomi$/, "");
  const ext = dot > 0 ? name.slice(dot) : "";
  const rewritten = rewriteValue(base, rules, newTally(rules)).replace(UNSAFE_NAME, "").trim();
  return `${rewritten || "document"}.innomi${ext}`;
}

export function processDocument(
  kind: DocKind,
  bytes: Uint8Array,
  name: string,
  rules: Rule[],
  options: CleanOptions,
  placeholders: Placeholders,
): DocumentResult {
  const tally = newTally(rules);
  const warnings: Finding[] = [];
  let out: Uint8Array;
  let preview: string;

  if (kind === "docx" || kind === "xlsx") {
    const pkg = openPackage(bytes, kind);
    if (kind === "docx") processDocx(pkg, rules, options, placeholders, tally);
    else processXlsx(pkg, rules, options, tally);
    preview = kind === "docx" ? docxText(pkg) : xlsxText(pkg, PREVIEW_LIMIT);
    out = pkg.save();
  } else {
    const decoded = decodeText(bytes);
    const text = rewriteValue(decoded.text, rules, tally);
    out = encodeText(text, decoded.encoding).bytes;
    preview = text;
    if (kind === "csv") {
      const separator = detectSeparator(decoded.text) ?? (extension(name) === "tsv" ? "\t" : ",");
      const breaking = rules.filter(
        (rule) =>
          rule.find.length > 0 &&
          (tally.counts[rule.id] ?? 0) > 0 &&
          [separator, '"', "\n", "\r"].some((c) => rule.replace.includes(c)),
      );
      warnings.push(...finding("separator", breaking.length, breaking.map((rule) => ["marker", rule.replace])));
    }
  }

  return {
    bytes: out,
    fileName: outputName(name, rules),
    mime: MIME[kind],
    counts: tally.counts,
    total: tally.total,
    preview: preview.slice(0, PREVIEW_LIMIT),
    previewTruncated: preview.length > PREVIEW_LIMIT,
    warnings,
  };
}
