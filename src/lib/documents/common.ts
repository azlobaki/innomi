import type { Rule } from "../types.ts";
import type { OfficePackage } from "./package.ts";
import { rewriteFragments, rewriteValue, type Tally } from "./rewrite.ts";
import {
  closest,
  descendants,
  elements,
  getAttr,
  ownText,
  removeNode,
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
  | "separator";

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
  return count > 0 || (details && details.length > 0) ? [{ id, count, details }] : [];
}

// ---------------------------------------------------------------------------
// Document properties

const APP_PRIVATE = ["Company", "Manager", "HyperlinkBase", "Template", "TotalTime", "TitlesOfParts", "HeadingPairs"];

/** Author, company, template path and friends, from docProps. */
export function metadataDetails(pkg: OfficePackage): [string, string][] {
  const details: [string, string][] = [];
  const core = pkg.xml("docProps/core.xml");
  if (core) {
    for (const child of core.root.children) {
      if (child.kind !== "element") continue;
      const value = ownText(child).trim();
      if (value && !/^dcterms:(created|modified)$/.test(child.name)) details.push([child.name, value]);
    }
  }
  const app = pkg.xml("docProps/app.xml");
  if (app) {
    for (const name of ["Company", "Manager", "Template", "HyperlinkBase"]) {
      for (const element of elements(app, name)) {
        const value = ownText(element).trim();
        if (value) details.push([name, value]);
      }
    }
  }
  const custom = pkg.xml("docProps/custom.xml");
  if (custom) {
    for (const property of elements(custom, "property")) {
      const name = getAttr(property, "name") ?? "";
      const value = [...descendants(property)].map(ownText).join("").trim();
      details.push([`custom:${name}`, value]);
    }
  }
  return details;
}

/** Empties the document properties a reader could trace back to a person. */
export function removeMetadata(pkg: OfficePackage): void {
  const core = pkg.xml("docProps/core.xml");
  if (core) core.root.children = [];
  const app = pkg.xml("docProps/app.xml");
  if (app) {
    for (const name of APP_PRIVATE) for (const element of elements(app, name)) removeNode(element);
  }
  pkg.removePart("docProps/custom.xml");
}

/** Keeps the properties but passes their text through the rules. */
export function rewriteMetadata(pkg: OfficePackage, rules: Rule[], tally: Tally): void {
  for (const path of ["docProps/core.xml", "docProps/app.xml", "docProps/custom.xml"]) {
    const doc = pkg.xml(path);
    if (doc) rewriteEveryText(doc, rules, tally);
  }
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

// ---------------------------------------------------------------------------
// Shared XML passes

/** Links to the outside world (mailto:, file paths, URLs) in every relationship file. */
export function rewriteExternalTargets(pkg: OfficePackage, rules: Rule[], tally: Tally): void {
  for (const { rels } of pkg.allRels()) {
    for (const rel of rels) {
      if (!rel.external) continue;
      const after = rewriteValue(rel.target, rules, tally);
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
  const groups = new Map<XElement | null, XElement[]>();
  for (const element of descendants(doc)) {
    if (!textNames.includes(element.name)) continue;
    const paragraph = closest(element, paragraphNames);
    let group = groups.get(paragraph);
    if (!group) {
      group = [];
      groups.set(paragraph, group);
    }
    group.push(element);
  }
  const changed: XElement[] = [];
  for (const group of groups.values()) {
    const texts = group.map(ownText);
    const rewritten = rewriteFragments(texts, rules, tally);
    if (!rewritten) continue;
    group.forEach((element, index) => {
      if (rewritten[index] !== texts[index]) {
        setText(element, rewritten[index]);
        changed.push(element);
      }
    });
  }
  return changed;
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
      else if (element.name === "w:tab") line += "\t";
      else if (element.name === "w:br" || element.name === "w:cr") line += "\n";
    }
    lines.push(line);
  }
  return lines;
}
