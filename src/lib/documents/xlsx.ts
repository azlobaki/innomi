import { anonymize } from "../anonymize.ts";
import type { Rule } from "../types.ts";
import {
  externalTargets,
  finding,
  metadataDetails,
  removeMetadata,
  rewriteAltText,
  rewriteAttributes,
  rewriteDrawingText,
  rewriteEveryText,
  rewriteExternalTargets,
  rewriteMetadata,
  rewriteParagraphs,
  type CleanOptions,
  type Finding,
} from "./common.ts";
import type { OfficePackage } from "./package.ts";
import { rewriteValue, type Tally } from "./rewrite.ts";
import {
  children,
  closest,
  createElement,
  descendants,
  elements,
  getAttr,
  hasDescendant,
  ownText,
  removeAttr,
  removeNode,
  setAttr,
  setText,
  type XDocument,
  type XElement,
} from "./xml.ts";

type Sheet = { name: string; state: string; path: string | null; element: XElement };

function workbook(pkg: OfficePackage): XDocument {
  const doc = pkg.xml("xl/workbook.xml");
  if (!doc) throw new Error("xl/workbook.xml is missing");
  return doc;
}

function sheets(pkg: OfficePackage): Sheet[] {
  const rels = pkg.rels("xl/workbook.xml");
  return elements(workbook(pkg), "sheet").map((element) => {
    const id = getAttr(element, "r:id");
    const rel = rels.find((r) => r.id === id);
    return {
      name: getAttr(element, "name") ?? "",
      state: getAttr(element, "state") ?? "visible",
      path: rel?.path ?? null,
      element,
    };
  });
}

function worksheetDocs(pkg: OfficePackage): { sheet: Sheet; doc: XDocument }[] {
  return sheets(pkg)
    .filter((sheet) => sheet.path && sheet.path.includes("/worksheets/") && pkg.has(sheet.path))
    .map((sheet) => ({ sheet, doc: pkg.xml(sheet.path!)! }));
}

const isTrue = (value: string | undefined) => value === "1" || value === "true";

const COMMENT_PARTS = /^xl\/(comments\d*\.xml|threadedComments\/.*\.xml|persons\/.*\.xml)$/;
const DRAWING_ANCHORS = ["xdr:twoCellAnchor", "xdr:oneCellAnchor", "xdr:absoluteAnchor"];

function commentCount(pkg: OfficePackage): number {
  let count = 0;
  for (const path of pkg.paths(/^xl\/comments\d*\.xml$/)) count += elements(pkg.xml(path)!, "comment").length;
  return count;
}

function pictureAnchors(pkg: OfficePackage): XElement[] {
  const found: XElement[] = [];
  for (const path of pkg.paths(/^xl\/drawings\/drawing\d*\.xml$/)) {
    for (const element of descendants(pkg.xml(path)!)) {
      if (DRAWING_ANCHORS.includes(element.name) && hasDescendant(element, ["xdr:pic"])) found.push(element);
    }
  }
  return found;
}

function workbookPaths(pkg: OfficePackage): XElement[] {
  return elements(workbook(pkg), "x15ac:absPath");
}

export function inspectXlsx(pkg: OfficePackage): Finding[] {
  const all = sheets(pkg);
  let hiddenRows = 0;
  let hiddenColumns = 0;
  let formulas = 0;
  let backgrounds = 0;
  for (const { doc } of worksheetDocs(pkg)) {
    for (const element of descendants(doc)) {
      if (element.name === "row" && isTrue(getAttr(element, "hidden"))) hiddenRows += 1;
      else if (element.name === "col" && isTrue(getAttr(element, "hidden"))) {
        const min = Number(getAttr(element, "min") ?? 1);
        const max = Number(getAttr(element, "max") ?? min);
        // Excel writes one <col> for every untouched column up to XFD.
        hiddenColumns += Number.isFinite(max - min) ? Math.min(max - min + 1, 16384) : 1;
      } else if (element.name === "f") formulas += 1;
      else if (element.name === "picture") backgrounds += 1;
    }
  }
  const metadata = metadataDetails(pkg);
  for (const path of workbookPaths(pkg)) metadata.push(["absPath", getAttr(path, "url") ?? ""]);
  for (const path of pkg.paths(/^xl\/comments\d*\.xml$/)) {
    for (const author of elements(pkg.xml(path)!, "author")) {
      const name = ownText(author).trim();
      if (name) metadata.push(["author", name]);
    }
  }
  for (const path of pkg.paths(/^xl\/persons\/.*\.xml$/)) {
    for (const person of elements(pkg.xml(path)!, "person")) {
      const name = getAttr(person, "displayName");
      if (name) metadata.push(["author", name]);
    }
  }
  const hiddenSheets = all.filter((sheet) => sheet.state !== "visible");
  const links = externalTargets(pkg, "/externalLinkPath");
  const embedded = pkg.paths(/^xl\/embeddings\//);
  return [
    ...finding(
      "hiddenSheets",
      hiddenSheets.length,
      hiddenSheets.map((sheet) => [sheet.state, sheet.name]),
    ),
    ...finding("hiddenRows", hiddenRows),
    ...finding("hiddenColumns", hiddenColumns),
    ...finding("formulas", formulas),
    ...finding("comments", commentCount(pkg)),
    ...finding("images", pictureAnchors(pkg).length + backgrounds),
    ...finding(
      "embedded",
      embedded.length,
      embedded.map((path) => ["file", path.slice(path.lastIndexOf("/") + 1)]),
    ),
    ...finding("metadata", metadata.length, metadata),
    ...finding(
      "externalLinks",
      Math.max(links.length, pkg.paths(/^xl\/externalLinks\/externalLink\d*\.xml$/).length),
      links.map((target) => ["file", target]),
    ),
    ...finding("macros", pkg.paths(/vbaProject\.bin$/).length),
  ];
}

// ---------------------------------------------------------------------------
// Formulas

/** Excel refuses these in a sheet name, and caps it at 31 characters. */
export function cleanSheetName(name: string): string {
  return name.replace(/[[\]:*?/\\]/g, "").replace(/^'+|'+$/g, "").slice(0, 31).trim();
}

const quoteSheet = (name: string) => `'${name.replace(/'/g, "''")}'`;

/**
 * Rewrites a formula: sheet names in references follow `renames`, and the
 * text inside string literals goes through `rules` (when given). Everything
 * else, cell references and function names, is left as it was, so the formula
 * still computes.
 */
export function rewriteFormula(
  formula: string,
  renames: Map<string, string>,
  rules: Rule[] | null,
  tally: Tally,
): string {
  if (renames.size === 0 && !rules) return formula;
  let out = "";
  let i = 0;
  while (i < formula.length) {
    const c = formula[i];
    if (c === '"') {
      // A string literal, "" standing for a quote.
      let j = i + 1;
      let literal = "";
      while (j < formula.length) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') {
            literal += '"';
            j += 2;
            continue;
          }
          break;
        }
        literal += formula[j++];
      }
      const rewritten = rules ? rewriteValue(literal, rules, tally) : literal;
      out += `"${rewritten.replace(/"/g, '""')}"`;
      i = j + 1;
    } else if (c === "'") {
      let j = i + 1;
      let name = "";
      while (j < formula.length) {
        if (formula[j] === "'") {
          if (formula[j + 1] === "'") {
            name += "'";
            j += 2;
            continue;
          }
          break;
        }
        name += formula[j++];
      }
      const renamed = formula[j + 1] === "!" ? renames.get(name) : undefined;
      out += renamed !== undefined ? quoteSheet(renamed) : formula.slice(i, j + 1);
      i = j + 1;
    } else if (/[\p{L}_\\]/u.test(c) && (i === 0 || !/[\p{L}\p{N}_.]/u.test(formula[i - 1]))) {
      let j = i;
      while (j < formula.length && /[\p{L}\p{N}_.]/u.test(formula[j])) j++;
      const word = formula.slice(i, j);
      const renamed = formula[j] === "!" ? renames.get(word) : undefined;
      out += renamed !== undefined ? quoteSheet(renamed) : word;
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Renames sheets through the rules, keeping names valid and distinct. */
function renameSheets(pkg: OfficePackage, rules: Rule[], tally: Tally): Map<string, string> {
  const renames = new Map<string, string>();
  const all = sheets(pkg);
  const taken = new Set(all.map((sheet) => sheet.name.toLowerCase()));
  all.forEach((sheet, index) => {
    const rewritten = rewriteValue(sheet.name, rules, tally);
    if (rewritten === sheet.name) return;
    taken.delete(sheet.name.toLowerCase());
    let name = cleanSheetName(rewritten) || `Sheet${index + 1}`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = `${cleanSheetName(rewritten).slice(0, 31 - suffix.length)}${suffix}`;
    }
    taken.add(name.toLowerCase());
    renames.set(sheet.name, name);
    setAttr(sheet.element, "name", name);
  });
  return renames;
}

/** Elements whose text is a formula, wherever Excel keeps them. */
const FORMULA_ELEMENTS = ["f", "formula", "formula1", "formula2", "xm:f", "c:f", "definedName"];

function rewriteFormulas(doc: XDocument, renames: Map<string, string>, rules: Rule[], tally: Tally): void {
  for (const element of descendants(doc)) {
    if (!FORMULA_ELEMENTS.includes(element.name)) continue;
    const before = ownText(element);
    // Chart references hold no literals worth rewriting, just sheet names.
    const after = rewriteFormula(before, renames, element.name === "c:f" ? null : rules, tally);
    if (after !== before) setText(element, after);
  }
}

// ---------------------------------------------------------------------------
// Cells

function inlineString(text: string): XElement {
  return createElement("is", [], [createElement("t", [["xml:space", "preserve"]], text)]);
}

/** Turns a cell into an inline string holding `text`. */
function makeInline(cell: XElement, text: string): void {
  for (const child of children(cell)) if (child.name === "v" || child.name === "is") removeNode(child);
  setAttr(cell, "t", "inlineStr");
  const is = inlineString(text);
  is.parent = cell;
  cell.children.push(is);
}

function rewriteCells(doc: XDocument, rules: Rule[], options: CleanOptions, tally: Tally): void {
  for (const cell of elements(doc, "c")) {
    const type = getAttr(cell, "t") ?? "n";
    const formula = children(cell, "f")[0];
    const value = children(cell, "v")[0];
    if (formula && options.flattenFormulas) {
      removeNode(formula);
      if (type === "str" && value) {
        makeInline(cell, rewriteValue(ownText(value), rules, tally));
        continue;
      }
    }
    if (type === "inlineStr") {
      const is = children(cell, "is")[0];
      if (is) rewriteParagraphs({ children: [is], root: is }, ["t"], ["is"], rules, tally);
    } else if (type === "str" && value) {
      // The cached result of a formula; Excel recomputes it, but the file keeps it.
      const before = ownText(value);
      const after = rewriteValue(before, rules, tally);
      if (after !== before) setText(value, after);
    } else if (type === "n" && value && !formula) {
      // A number is only replaced when a rule names it whole: a rule "45"
      // must not turn the date serial 45231 into text.
      const before = ownText(value);
      const result = anonymize(before, rules);
      if (result.total === 1 && result.sourcePieces.length === 1) {
        makeInline(cell, rewriteValue(before, rules, tally));
      }
    }
  }
}

// ---------------------------------------------------------------------------

function removeComments(pkg: OfficePackage): void {
  // The comment boxes are drawn by a VML part the sheet points at.
  for (const { sheet } of worksheetDocs(pkg)) {
    const rels = pkg.rels(sheet.path!);
    if (!rels.some((rel) => /\/comments$/.test(rel.type))) continue;
    for (const rel of rels) {
      if (rel.path && rel.type.endsWith("/vmlDrawing")) {
        pkg.dropReferences(pkg.removePart(rel.path), ["legacyDrawing"]);
      }
    }
  }
  for (const path of pkg.paths(COMMENT_PARTS)) pkg.removePart(path);
}

function removePictures(pkg: OfficePackage): void {
  pictureAnchors(pkg).forEach(removeNode);
  for (const { doc } of worksheetDocs(pkg)) elements(doc, "picture").forEach(removeNode);
}

function stripPersonalData(pkg: OfficePackage): void {
  removeMetadata(pkg);
  const book = workbook(pkg);
  // The folder the file was saved from, often with the user's name in it.
  for (const path of workbookPaths(pkg)) {
    const wrapper = closest(path, ["mc:AlternateContent"]);
    removeNode(wrapper ?? path);
  }
  for (const element of elements(book, "fileSharing")) removeAttr(element, "userName");
  for (const path of pkg.paths(/^xl\/comments\d*\.xml$/)) {
    for (const author of elements(pkg.xml(path)!, "author")) setText(author, "");
  }
  for (const path of pkg.paths(/^xl\/persons\/.*\.xml$/)) {
    for (const person of elements(pkg.xml(path)!, "person")) {
      setAttr(person, "displayName", "");
      for (const name of ["userId", "providerId"]) removeAttr(person, name);
    }
  }
}

export function processXlsx(pkg: OfficePackage, rules: Rule[], options: CleanOptions, tally: Tally): void {
  if (options.removeComments) removeComments(pkg);
  if (options.removeImages) removePictures(pkg);

  const renames = renameSheets(pkg, rules, tally);

  const strings = pkg.xml("xl/sharedStrings.xml");
  if (strings) rewriteParagraphs(strings, ["t"], ["si"], rules, tally);

  for (const { doc } of worksheetDocs(pkg)) {
    rewriteCells(doc, rules, options, tally);
    rewriteFormulas(doc, renames, rules, tally);
    for (const name of ["oddHeader", "oddFooter", "evenHeader", "evenFooter", "firstHeader", "firstFooter"]) {
      for (const element of elements(doc, name)) rewriteEveryText({ children: [element], root: element }, rules, tally);
    }
    rewriteAttributes(doc, ["display", "tooltip", "prompt", "promptTitle", "error", "errorTitle"], rules, tally);
    // Links to a place in the workbook name the sheet they lead to.
    for (const link of elements(doc, "hyperlink")) {
      const location = getAttr(link, "location");
      if (location) setAttr(link, "location", rewriteFormula(location, renames, null, tally));
    }
  }
  if (options.flattenFormulas) pkg.removePart("xl/calcChain.xml");
  rewriteFormulas(workbook(pkg), renames, rules, tally);

  for (const path of pkg.paths(/^xl\/comments\d*\.xml$/)) {
    const doc = pkg.xml(path)!;
    rewriteParagraphs(doc, ["t"], ["text"], rules, tally);
    if (!options.removeMetadata) {
      for (const author of elements(doc, "author")) rewriteEveryText({ children: [author], root: author }, rules, tally);
    }
  }
  for (const path of pkg.paths(/^xl\/threadedComments\/.*\.xml$/)) {
    for (const text of elements(pkg.xml(path)!, "text")) rewriteEveryText({ children: [text], root: text }, rules, tally);
  }
  if (!options.removeMetadata) {
    for (const path of pkg.paths(/^xl\/persons\/.*\.xml$/)) {
      rewriteAttributes(pkg.xml(path)!, ["displayName"], rules, tally);
    }
  }
  for (const path of pkg.paths(/^xl\/(drawings\/drawing\d*|charts\/chart\d*|diagrams\/(data|drawing)\d*)\.xml$/)) {
    const doc = pkg.xml(path)!;
    rewriteDrawingText(doc, rules, tally);
    rewriteAltText(doc, rules, tally);
    rewriteFormulas(doc, renames, rules, tally);
    for (const value of elements(doc, "c:v")) rewriteEveryText({ children: [value], root: value }, rules, tally);
  }
  // Pivot caches keep their own copy of the source data.
  for (const path of pkg.paths(/^xl\/pivotCache\/pivotCache(Definition|Records)\d*\.xml$/)) {
    const doc = pkg.xml(path)!;
    for (const element of elements(doc, "s")) {
      const value = getAttr(element, "v");
      if (value !== undefined) {
        const after = rewriteValue(value, rules, tally);
        if (after !== value) setAttr(element, "v", after);
      }
    }
    rewriteAttributes(doc, ["caption"], rules, tally);
    for (const field of elements(doc, "cacheField")) rewriteAttributes({ children: [field], root: field }, ["name"], rules, tally);
    for (const source of elements(doc, "worksheetSource")) {
      const sheet = getAttr(source, "sheet");
      const renamed = sheet !== undefined ? renames.get(sheet) : undefined;
      if (renamed !== undefined) setAttr(source, "sheet", renamed);
    }
  }
  for (const path of pkg.paths(/^xl\/pivotTables\/pivotTable\d*\.xml$/)) {
    const doc = pkg.xml(path)!;
    for (const field of elements(doc, "dataField")) rewriteAttributes({ children: [field], root: field }, ["name"], rules, tally);
    rewriteAttributes(doc, ["n"], rules, tally);
  }
  // A table's column names must match its header cells, which the rules just changed.
  for (const path of pkg.paths(/^xl\/tables\/table\d*\.xml$/)) {
    const doc = pkg.xml(path)!;
    for (const column of elements(doc, "tableColumn")) {
      rewriteAttributes({ children: [column], root: column }, ["name"], rules, tally);
    }
  }
  rewriteExternalTargets(pkg, rules, tally);

  if (options.removeMetadata) stripPersonalData(pkg);
  else rewriteMetadata(pkg, rules, tally);
  if (options.removeImages) pkg.collectImages();
}

// ---------------------------------------------------------------------------
// Preview

function columnIndex(ref: string): number {
  let index = 0;
  for (const c of ref) {
    if (c < "A" || c > "Z") break;
    index = index * 26 + (c.charCodeAt(0) - 64);
  }
  return index - 1;
}

/** Every sheet as tab-separated rows, under its name. */
export function xlsxText(pkg: OfficePackage, limit: number): string {
  const strings = pkg.xml("xl/sharedStrings.xml");
  const shared = strings
    ? elements(strings, "si").map((si) =>
        [...descendants(si)]
          .filter((element) => element.name === "t" && closest(element, ["rPh"]) === null)
          .map(ownText)
          .join(""),
      )
    : [];
  const out: string[] = [];
  let size = 0;
  for (const { sheet, doc } of worksheetDocs(pkg)) {
    out.push(`## ${sheet.name}`);
    for (const row of elements(doc, "row")) {
      const cells: string[] = [];
      for (const cell of children(row, "c")) {
        const index = columnIndex(getAttr(cell, "r") ?? "");
        const type = getAttr(cell, "t") ?? "n";
        const v = children(cell, "v")[0];
        let text = "";
        if (type === "s" && v) text = shared[Number(ownText(v))] ?? "";
        else if (type === "inlineStr") {
          const is = children(cell, "is")[0];
          text = is ? elements(is, "t").map(ownText).join("") : "";
        } else if (v) text = ownText(v);
        while (index >= 0 && cells.length < index) cells.push("");
        cells.push(text);
      }
      const line = cells.join("\t");
      out.push(line);
      size += line.length + 1;
      if (size > limit) return out.join("\n");
    }
    out.push("");
  }
  return out.join("\n");
}
