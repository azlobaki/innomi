import type { Rule } from "../types.ts";
import { TEXT_EXTENSIONS } from "./formats.ts";
import { NO_CLEANING, fileName, finding, mediaFiles, type CleanOptions, type Finding, type Placeholders } from "./common.ts";
import { checkDocx, docxText, inspectDocx, processDocx } from "./docx.ts";
import { DocumentError, OfficePackage } from "./package.ts";
import { decodeText, detectSeparator, encodeText } from "./plain.ts";
import { usualForms } from "../restore.ts";
import { HTML_CODEC, JSON_CODEC, QUOTED_PRINTABLE_CODEC, rewriteEncoded, type Codec } from "./encoded.ts";
import { newTally, rewriteValue, type Tally } from "./rewrite.ts";
import { packageLeftovers, textLeftovers } from "./verify.ts";
import { checkXlsx, inspectXlsx, processXlsx, xlsxText } from "./xlsx.ts";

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
  if (kind === "docx") checkDocx(pkg);
  else checkXlsx(pkg);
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
  /** The usual spelling of each value met, by rule id, for a later restore. */
  forms: Record<string, string>;
  /** Problems with the output itself, such as a value still found in it. */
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

/** How deep to follow documents embedded in documents. */
const MAX_DEPTH = 3;

type Job = {
  rules: Rule[];
  options: CleanOptions;
  placeholders: Placeholders;
  restoring: boolean;
  tally: Tally;
  imagesLeft: [string, string][];
  embeddedKept: [string, string][];
};

function processPackage(pkg: OfficePackage, kind: "docx" | "xlsx", job: Job, depth = 0): Uint8Array {
  const { rules, options, placeholders, restoring, tally } = job;
  if (kind === "docx") processDocx(pkg, rules, options, placeholders, tally);
  else processXlsx(pkg, rules, options, tally, restoring);

  // The workbook behind a chart, a letter dropped in a sheet: same rules, same cleaning.
  for (const path of pkg.paths(/^(word|xl|ppt)\/(embeddings|activeX)\/[^/]+$/)) {
    if (path.endsWith(".xml")) continue;
    const inner = /\.(docx|docm|dotx)$/i.test(path) ? "docx" : /\.(xlsx|xlsm|xltx)$/i.test(path) ? "xlsx" : null;
    try {
      if (!inner || depth >= MAX_DEPTH) throw new DocumentError("unsupported");
      pkg.files.set(path, processPackage(openPackage(pkg.files.get(path)!, inner), inner, job, depth + 1));
    } catch (error) {
      if (!(error instanceof DocumentError)) throw error;
      job.embeddedKept.push(["file", fileName(path)]);
    }
  }
  if (options.removeImages) for (const path of mediaFiles(pkg)) job.imagesLeft.push(["file", fileName(path)]);
  return pkg.save();
}

/** The format a text file writes some characters in code with. */
function codecOf(ext: string, text: string): Codec | null {
  if (ext === "json") return JSON_CODEC;
  if (ext === "html" || ext === "htm" || ext === "xml") return HTML_CODEC;
  if (ext === "eml" && /^Content-Transfer-Encoding:\s*quoted-printable/im.test(text)) return QUOTED_PRINTABLE_CODEC;
  return null;
}

export function processDocument(
  kind: DocKind,
  bytes: Uint8Array,
  name: string,
  rules: Rule[],
  options: CleanOptions,
  placeholders: Placeholders,
  { restoring = false }: { restoring?: boolean } = {},
): DocumentResult {
  const tally = newTally(rules);
  const warnings: Finding[] = [];
  const hasRules = rules.some((rule) => rule.find.length > 0);
  let out: Uint8Array;
  let preview: string;

  if (kind === "docx" || kind === "xlsx") {
    const pkg = openPackage(bytes, kind);
    const job: Job = { rules, options, placeholders, restoring, tally, imagesLeft: [], embeddedKept: [] };
    out = processPackage(pkg, kind, job);
    preview = kind === "docx" ? docxText(pkg) : xlsxText(pkg, PREVIEW_LIMIT);
    if (!restoring) {
      const spellings = [...tally.spellings.values()].flatMap((forms) => [...forms.keys()]);
      const left = packageLeftovers(out, rules, spellings);
      warnings.push(...finding("leftover", left.length, left));
    }
    warnings.push(...finding("imagesLeft", job.imagesLeft.length, job.imagesLeft));
    if (hasRules) warnings.push(...finding("embeddedKept", job.embeddedKept.length, job.embeddedKept));
  } else {
    const { text: source, encoding } = decodeText(bytes);
    const ext = extension(name);
    const codec = codecOf(ext, source);
    // A line break in a table starts another row: no value runs over it.
    const matching = { acrossLines: kind !== "csv" };
    const text = codec ? rewriteEncoded(source, codec, rules, tally, matching) : rewriteValue(source, rules, tally, matching);
    out = encodeText(text, encoding).bytes;
    preview = text;
    if (kind === "csv") {
      const separator = detectSeparator(source) ?? (ext === "tsv" ? "\t" : ",");
      const breaking = rules.filter(
        (rule) =>
          rule.find.length > 0 &&
          (tally.counts[rule.id] ?? 0) > 0 &&
          [separator, '"', "\n", "\r"].some((c) => rule.replace.includes(c)),
      );
      warnings.push(...finding("separator", breaking.length, breaking.map((rule) => ["marker", rule.replace])));
    }
    if (!restoring) {
      const left = textLeftovers(text, name, rules, { isMail: ext === "eml", ...matching });
      warnings.push(...finding("leftover", left.length, left));
    }
    if (hasRules && ext === "eml") {
      const encoded = source.match(/^Content-Transfer-Encoding:\s*base64|=\?[^?\s]+\?B\?/gim)?.length ?? 0;
      warnings.push(...finding("encodedParts", encoded));
    }
    if (encoding === "utf-8-mixed") {
      warnings.push(...finding("encoding", source.match(/(?<![\ud800-\udbff])[\udc80-\udcff]/g)?.length ?? 1));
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
    forms: usualForms(tally.spellings),
    warnings,
  };
}
