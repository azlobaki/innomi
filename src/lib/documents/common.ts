import type { Rule } from "../types.ts";
import type { OfficePackage } from "./package.ts";
import { URL_CODEC, rewriteEncoded } from "./encoded.ts";
import { rewriteFragments, rewriteValue, rewriteWhole, type Tally } from "./rewrite.ts";
import {
  closest,
  createElement,
  descendants,
  elements,
  getAttr,
  ownText,
  removeAttr,
  removeNode,
  replaceNode,
  setAttr,
  setText,
  type XDocument,
  type XElement,
} from "./xml.ts";

/** What an inspection found in a file, before or after processing. */
export type FindingId =
  | "images"
  | "comments"
  | "revisions"
  | "hiddenText"
  | "embedded"
  | "metadata"
  | "hiddenSheets"
  | "hiddenRows"
  | "hiddenColumns"
  | "formulas"
  | "externalLinks"
  | "macros"
  | "separator"
  /** A picture of the first page, kept in the package. */
  | "thumbnail"
  /** A value a rule looks for is still in the output: `[value, where]`. */
  | "leftover"
  | "imagesLeft"
  /** Embedded files the rules cannot be applied to. */
  | "embeddedKept"
  /** Parts of an e-mail written in base64. */
  | "encodedParts"
  /** Bytes that do not fit the encoding of a text file. */
  | "encoding";

export type Finding = {
  id: FindingId;
  count: number;
  /** Values worth showing, such as `["dc:creator", "Jean Dupont"]`. */
  details?: [string, string][];
};

export type CleanOptions = {
  removeImages: boolean;
  removeMetadata: boolean;
  removeComments: boolean;
  acceptRevisions: boolean;
  removeHiddenText: boolean;
  removeEmbedded: boolean;
  flattenFormulas: boolean;
};

export const NO_CLEANING: CleanOptions = {
  removeImages: false,
  removeMetadata: false,
  removeComments: false,
  acceptRevisions: false,
  removeHiddenText: false,
  removeEmbedded: false,
  flattenFormulas: false,
};

/** Text written in place of what was removed, in the interface language. */
export type Placeholders = { image: string; object: string };

export function finding(id: FindingId, count: number, details?: [string, string][]): Finding[] {
  return count > 0 || (details && details.length > 0) ? [details ? { id, count, details } : { id, count }] : [];
}

// ---------------------------------------------------------------------------
// Document properties

const APP_PRIVATE = ["Company", "Manager", "HyperlinkBase", "Template", "TotalTime", "TitlesOfParts", "HeadingPairs"];

const coreParts = (pkg: OfficePackage) => pkg.partsOfType("/core-properties", /^docProps\/core\.xml$/);
const appParts = (pkg: OfficePackage) => pkg.partsOfType("/extended-properties", /^docProps\/app\.xml$/);
const customParts = (pkg: OfficePackage) => pkg.partsOfType("/custom-properties", /^docProps\/custom\.xml$/);
const thumbnails = (pkg: OfficePackage) => pkg.partsOfType("/thumbnail", /^docProps\/thumbnail\.\w+$/);

export const thumbnailFinding = (pkg: OfficePackage): Finding[] => finding("thumbnail", thumbnails(pkg).length);

export function removeThumbnail(pkg: OfficePackage): void {
  for (const path of thumbnails(pkg)) pkg.removePart(path);
}

/** Author, company, template path and friends, from docProps. */
export function metadataDetails(pkg: OfficePackage): [string, string][] {
  const details: [string, string][] = [];
  for (const path of coreParts(pkg)) {
    for (const child of pkg.xml(path)!.root.children) {
      if (child.kind !== "element") continue;
      const value = ownText(child).trim();
      if (value && !/^dcterms:(created|modified)$/.test(child.name)) details.push([child.name, value]);
    }
  }
  for (const path of appParts(pkg)) {
    for (const name of ["Company", "Manager", "Template", "HyperlinkBase"]) {
      for (const element of elements(pkg.xml(path)!, name)) {
        const value = ownText(element).trim();
        if (value) details.push([name, value]);
      }
    }
  }
  for (const path of customParts(pkg)) {
    for (const property of elements(pkg.xml(path)!, "property")) {
      const name = getAttr(property, "name") ?? "";
      const value = [...descendants(property)].map(ownText).join("").trim();
      details.push([`custom:${name}`, value]);
    }
  }
  return details;
}

/** Empties the document properties a reader could trace back to a person. */
export function removeMetadata(pkg: OfficePackage): void {
  for (const path of coreParts(pkg)) pkg.xml(path)!.root.children = [];
  for (const path of appParts(pkg)) {
    for (const name of APP_PRIVATE) for (const element of elements(pkg.xml(path)!, name)) removeNode(element);
  }
  for (const path of customParts(pkg)) pkg.removePart(path);
}

/** Keeps the properties but passes their text through the rules. */
export function rewriteMetadata(pkg: OfficePackage, rules: Rule[], tally: Tally): void {
  for (const path of [...coreParts(pkg), ...appParts(pkg)]) rewriteEveryText(pkg.xml(path)!, rules, tally);
  for (const path of customParts(pkg)) rewriteLoosely(pkg.xml(path)!, rules, tally);
}

/** Each text node on its own: for data parts with no notion of a paragraph. */
export function rewriteEveryText(doc: XDocument, rules: Rule[], tally: Tally): void {
  for (const element of descendants(doc)) {
    if (!element.children.some((child) => child.kind === "text")) continue;
    const before = ownText(element);
    const after = rewriteValue(before, rules, tally);
    if (after !== before) setText(element, after);
  }
}

export const NUMBER = /^[-+]?\d+(?:[.,]\d+)?(?:e[-+]?\d+)?$/i;
/** Attributes that wire a file together rather than say something. */
const WIRING = /^(?:xmlns(?::.*)?|r:.*|xml:.*|xr\d*:.*|\w*[iI]d|uid|guid|uri|type|ref|Requires|mc:Ignorable|fmla\w*|textlink)$/;
/** A short number in an attribute is a size or a version far more often than a value to hide. */
export const isShortNumber = (value: string) => NUMBER.test(value.trim()) && value.replace(/\D/g, "").length < 5;

/**
 * Every text and every attribute, for parts with no structure to break: data
 * caches, custom XML, connections. A number goes only when a rule names it
 * whole. Formulas are left to `rewriteFormulas`.
 */
export function rewriteLoosely(doc: XDocument, rules: Rule[], tally: Tally): void {
  const rewrite = (value: string) =>
    NUMBER.test(value.trim()) ? (rewriteWhole(value, rules, tally) ?? value) : rewriteValue(value, rules, tally);
  for (const element of descendants(doc)) {
    if (!/(?:^|:)f$|formula/i.test(element.name) && element.children.some((child) => child.kind === "text")) {
      const before = ownText(element);
      const after = rewrite(before);
      if (after !== before) setText(element, after);
    }
    for (const [name, value] of [...element.attrs]) {
      if (value.length === 0 || WIRING.test(name) || isShortNumber(value)) continue;
      const after = rewrite(value);
      if (after !== value) setAttr(element, name, after);
    }
  }
}

/** The attributes of these elements that hold free text: element name → attribute names. */
export type FreeText = Record<string, string[]>;

export function rewriteFreeText(doc: XDocument, places: FreeText, rules: Rule[], tally: Tally): void {
  for (const element of descendants(doc)) {
    for (const name of places[element.name] ?? []) {
      const value = getAttr(element, name);
      if (value === undefined) continue;
      const after = NUMBER.test(value) ? (rewriteWhole(value, rules, tally) ?? value) : rewriteValue(value, rules, tally);
      if (after !== value) setAttr(element, name, after);
    }
  }
}

/** Watermarks, alt text and links of the old VML drawings, whatever the shape. */
export function rewriteVml(doc: XDocument, rules: Rule[], tally: Tally): void {
  for (const element of descendants(doc)) {
    if (!/^[vo]:/.test(element.name)) continue;
    for (const name of ["string", "alt", "title", "href", "o:title", "o:href"]) {
      const value = getAttr(element, name);
      if (value === undefined) continue;
      const after = rewriteValue(value, rules, tally);
      if (after !== value) setAttr(element, name, after);
    }
  }
}

/**
 * Names other parts of the file refer to (bookmarks, tables, defined names):
 * they allow no space nor bracket, and must stay distinct. Remembers each
 * renaming, so every reference can follow.
 */
export class Identifiers {
  readonly renamed = new Map<string, string>();
  private readonly taken = new Set<string>();
  private readonly rules: Rule[];
  private readonly tally: Tally;
  private readonly maxLength: number;

  constructor(existing: Iterable<string>, rules: Rule[], tally: Tally, maxLength = 200) {
    for (const name of existing) this.taken.add(name.toLowerCase());
    this.rules = rules;
    this.tally = tally;
    this.maxLength = maxLength;
  }

  rename(name: string): string {
    const known = this.renamed.get(name.toLowerCase());
    if (known !== undefined) return known;
    let rewritten = rewriteValue(name, this.rules, this.tally);
    // "Alice Martin" can only be written Alice_Martin here.
    if (rewritten === name) {
      const spaced = name.replace(/_/g, " ");
      rewritten = rewriteValue(spaced, this.rules, this.tally);
      if (rewritten === spaced) return name;
    }
    let base = rewritten.replace(/[^\p{L}\p{N}_]+/gu, "_").replace(/^_+|_+$/g, "") || "x";
    // "P1" or "R2C3" would read as a cell, and a digit cannot come first.
    if (/^(?:\p{N}|[a-z]{1,3}\d+$|r\d*(?:c\d*)?$|c\d*$)/iu.test(base)) base = `_${base}`;
    const next = distinct(base, this.taken, this.maxLength, (n) => `_${n}`);
    this.renamed.set(name.toLowerCase(), next);
    return next;
  }
}

/** `base`, or `base` with the first number that makes it unlike every name in `taken`, which it joins. */
export function distinct(base: string, taken: Set<string>, maxLength: number, suffix: (n: number) => string): string {
  let name = base.slice(0, maxLength);
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = base.slice(0, maxLength - suffix(n).length) + suffix(n);
  taken.add(name.toLowerCase());
  return name;
}

/** Pictures used as a fill, a bullet or a leftover fallback: the shape stays, empty. */
export function removePictureFills(doc: XDocument): void {
  for (const element of [...descendants(doc)]) {
    if (!element.parent) continue;
    if (element.name === "v:imagedata" || element.name === "w:numPicBullet" || element.name === "w:lvlPicBulletId") {
      removeNode(element);
    } else if (element.name === "a:blip") {
      const fill = element.parent;
      if (fill.name === "a:blipFill") replaceNode(fill, [createElement("a:noFill")]);
      else removeNode(element);
    } else if (element.name === "v:fill" || element.name === "v:stroke") {
      for (const name of ["r:id", "o:relid"]) removeAttr(element, name);
    }
  }
}

export const mediaFiles = (pkg: OfficePackage): string[] => pkg.paths(/^(word|xl)\/media\//);

export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

// ---------------------------------------------------------------------------
// Shared XML passes

/** Links to the outside world (mailto:, file paths, URLs) in every relationship file. */
export function rewriteExternalTargets(pkg: OfficePackage, rules: Rule[], tally: Tally): void {
  for (const { rels } of pkg.allRels()) {
    for (const rel of rels) {
      if (!rel.external) continue;
      const after = rewriteEncoded(rel.target, URL_CODEC, rules, tally);
      if (after !== rel.target) setAttr(rel.element, "Target", after);
    }
  }
}

export function externalTargets(pkg: OfficePackage, typeSuffix: string): string[] {
  const targets: string[] = [];
  for (const { rels } of pkg.allRels()) {
    for (const rel of rels) if (rel.external && rel.type.endsWith(typeSuffix)) targets.push(rel.target);
  }
  return targets;
}

/** What Word shows for these elements of a run: they separate words, or join them. */
function separatorText(element: XElement): string | null {
  if (element.name === "a:br") return "\n";
  // `w:tab` also declares a tab stop, outside of any run.
  if (element.parent?.name !== "w:r") return null;
  switch (element.name) {
    case "w:tab":
    case "w:ptab":
      return "\t";
    case "w:cr":
      return "\n";
    case "w:br":
      return /^(page|column)$/.test(getAttr(element, "w:type") ?? "") ? "\n\n" : "\n";
    case "w:noBreakHyphen":
      return "-";
    case "w:softHyphen":
      return "\u00ad";
    default:
      return null;
  }
}

/**
 * Groups text elements by the paragraph that holds them, then rewrites each
 * paragraph as one text so a match split over several runs is still found.
 */
export function rewriteParagraphs(
  doc: XDocument,
  textNames: string[],
  paragraphNames: string[],
  rules: Rule[],
  tally: Tally,
): XElement[] {
  type Fragment = { element: XElement; text: string; fixed: boolean };
  const groups = new Map<XElement | null, Fragment[]>();
  for (const element of descendants(doc)) {
    const isText = textNames.includes(element.name);
    const separator = isText ? null : separatorText(element);
    if (!isText && separator === null) continue;
    const paragraph = closest(element, paragraphNames);
    let group = groups.get(paragraph);
    if (!group) {
      group = [];
      groups.set(paragraph, group);
    }
    group.push({ element, text: separator ?? ownText(element), fixed: !isText });
  }
  const changed: XElement[] = [];
  for (const group of groups.values()) {
    if (group.every((fragment) => fragment.fixed)) continue;
    const rewritten = rewriteFragments(
      group.map((fragment) => fragment.text),
      rules,
      tally,
      group.map((fragment) => fragment.fixed),
    );
    if (!rewritten) continue;
    group.forEach(({ element, text, fixed }, index) => {
      if (rewritten[index] === text) return;
      if (fixed) {
        // A hyphen or a break inside the text that was replaced.
        if (rewritten[index] === "") removeNode(element);
        return;
      }
      setText(element, rewritten[index]);
      changed.push(element);
    });
  }
  return changed;
}

/** A chart's text, and the copies of the cells it draws. */
export function rewriteChart(doc: XDocument, rules: Rule[], tally: Tally): void {
  rewriteDrawingText(doc, rules, tally);
  rewriteAltText(doc, rules, tally);
  for (const value of elements(doc, "c:v")) {
    const before = ownText(value);
    if (closest(value, ["c:numCache", "c:numLit"])) {
      // A figure cannot become text: a point that must go is left out.
      if (rewriteWhole(before, rules, tally) !== null) removeNode(closest(value, ["c:pt"]) ?? value);
      continue;
    }
    const after = rewriteValue(before, rules, tally);
    if (after !== before) setText(value, after);
  }
}

/** DrawingML text (charts, shapes, SmartArt), paragraph by paragraph. */
export function rewriteDrawingText(doc: XDocument, rules: Rule[], tally: Tally): void {
  rewriteParagraphs(doc, ["a:t"], ["a:p"], rules, tally);
}

/** Attributes holding free text, rewritten wherever they appear. */
export function rewriteAttributes(doc: XDocument, names: string[], rules: Rule[], tally: Tally): void {
  for (const element of descendants(doc)) {
    for (const [name, value] of element.attrs) {
      if (!names.includes(name)) continue;
      const after = rewriteValue(value, rules, tally);
      if (after !== value) setAttr(element, name, after);
    }
  }
}

/** Alt text and names of pictures and shapes: `descr`, `title`, `name` on non-visual properties. */
export function rewriteAltText(doc: XDocument, rules: Rule[], tally: Tally): void {
  for (const element of descendants(doc)) {
    if (!/:(docPr|cNvPr)$/.test(element.name)) continue;
    for (const name of ["descr", "title", "name"]) {
      const value = getAttr(element, name);
      if (value === undefined) continue;
      const after = rewriteValue(value, rules, tally);
      if (after !== value) setAttr(element, name, after);
    }
  }
}

/** Plain text of DrawingML or WordprocessingML paragraphs, one per line. */
export function paragraphLines(doc: XDocument, textNames: string[], paragraphName: string): string[] {
  const lines: string[] = [];
  for (const paragraph of elements(doc, paragraphName)) {
    let line = "";
    for (const element of descendants(paragraph)) {
      if (closest(element, [paragraphName]) !== paragraph) continue;
      if (textNames.includes(element.name)) line += ownText(element);
      else line += separatorText(element)?.replace("\u00ad", "") ?? "";
    }
    lines.push(line);
  }
  return lines;
}
