import type { Rule } from "../types.ts";
import {
  Identifiers,
  distinct,
  externalTargets,
  fileName,
  finding,
  mediaFiles,
  metadataDetails,
  removeMetadata,
  removePictureFills,
  removeThumbnail,
  rewriteAltText,
  rewriteAttributes,
  rewriteChart,
  rewriteDrawingText,
  rewriteEveryText,
  rewriteExternalTargets,
  rewriteFreeText,
  rewriteLoosely,
  rewriteMetadata,
  rewriteParagraphs,
  rewriteVml,
  thumbnailFinding,
  type CleanOptions,
  type Finding,
  type FreeText,
} from "./common.ts";
import { EXCEL_CODEC, HTML_CODEC, rewriteEncoded } from "./encoded.ts";
import { DocumentError, type OfficePackage } from "./package.ts";
import { rewriteValue, rewriteWhole, type Tally } from "./rewrite.ts";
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

type Sheet = { name: string; state: string; path: string | null; type: string; element: XElement };

const workbookPath = (pkg: OfficePackage) => pkg.mainPart("xl/workbook.xml");

function workbook(pkg: OfficePackage): XDocument {
  const doc = pkg.xml(workbookPath(pkg));
  if (!doc) throw new DocumentError("corrupt");
  return doc;
}

function sheets(pkg: OfficePackage): Sheet[] {
  const rels = pkg.rels(workbookPath(pkg));
  return elements(workbook(pkg), "sheet").map((element) => {
    const id = getAttr(element, "r:id");
    const rel = rels.find((r) => r.id === id);
    return {
      name: getAttr(element, "name") ?? "",
      state: getAttr(element, "state") ?? "visible",
      path: rel?.path && pkg.has(rel.path) ? rel.path : null,
      type: rel?.type ?? "",
      element,
    };
  });
}

/** Refuses what is not an Excel workbook rather than hand it back untouched. */
export function checkXlsx(pkg: OfficePackage): void {
  workbook(pkg);
  if (!sheets(pkg).some((sheet) => sheet.path)) throw new DocumentError("unknown");
}

function worksheetDocs(pkg: OfficePackage): { path: string; sheet: Sheet; doc: XDocument }[] {
  return sheets(pkg)
    .filter((sheet) => sheet.path && sheet.type.endsWith("/worksheet"))
    .map((sheet) => ({ path: sheet.path!, sheet, doc: pkg.xml(sheet.path!)! }));
}

/** Every kind of sheet, whether the workbook still lists it or not. */
const sheetPaths = (pkg: OfficePackage) => [
  ...new Set([
    ...sheets(pkg).flatMap((sheet) => sheet.path ?? []),
    ...pkg.paths(/^xl\/(work|chart|dialog|macro)sheets\/[^/]+\.xml$/),
  ]),
];

const isTrue = (value: string | undefined) => value === "1" || value === "true";

const commentParts = (pkg: OfficePackage) => pkg.partsOfType("/comments", /^xl\/comments\d*\.xml$/);
const threadParts = (pkg: OfficePackage) => pkg.partsOfType("/threadedComment", /^xl\/threadedComments\/[^/]+\.xml$/);
const personParts = (pkg: OfficePackage) => pkg.partsOfType("/person", /^xl\/persons\/[^/]+\.xml$/);
const drawingParts = (pkg: OfficePackage) => pkg.partsOfType("/drawing", /^xl\/drawings\/drawing\d*\.xml$/);
const DRAWING_ANCHORS = ["xdr:twoCellAnchor", "xdr:oneCellAnchor", "xdr:absoluteAnchor"];

function commentCount(pkg: OfficePackage): number {
  let count = 0;
  for (const path of commentParts(pkg)) count += elements(pkg.xml(path)!, "comment").length;
  return count;
}

function pictureAnchors(pkg: OfficePackage): XElement[] {
  const found: XElement[] = [];
  for (const path of drawingParts(pkg)) {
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
      else if (element.name === "picture" || element.name === "legacyDrawingHF") backgrounds += 1;
    }
  }
  const metadata = metadataDetails(pkg);
  for (const path of workbookPaths(pkg)) metadata.push(["absPath", getAttr(path, "url") ?? ""]);
  for (const path of commentParts(pkg)) {
    for (const author of elements(pkg.xml(path)!, "author")) {
      const name = ownText(author).trim();
      if (name) metadata.push(["author", name]);
    }
  }
  for (const path of personParts(pkg)) {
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
    ...finding("images", Math.max(pictureAnchors(pkg).length + backgrounds, mediaFiles(pkg).length)),
    ...finding(
      "embedded",
      embedded.length,
      embedded.map((path) => ["file", fileName(path)]),
    ),
    ...finding("metadata", metadata.length, metadata),
    ...thumbnailFinding(pkg),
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

/** Names a formula may use that the rules changed. Table and defined names are keyed in lower case. */
export type References = {
  names: Map<string, string>;
  /** By table, then by column. */
  columns: Map<string, Map<string, string>>;
  /** Sheets of other workbooks, by the number between brackets. */
  linked: Map<string, Map<string, string>>;
};

const NO_REFERENCES: References = { names: new Map(), columns: new Map(), linked: new Map() };

/** Rewrites what is between brackets after a table name: `[Col]`, `[@Col]`, `[[#This Row],[Col]]`. */
function rewriteColumns(source: string, start: number, renamed: (column: string) => string | undefined): { text: string; end: number } {
  let out = "[";
  let literal = "";
  let nested = false;
  let i = start + 1;
  while (i < source.length && source[i] !== "]") {
    if (source[i] === "[") {
      nested = true;
      const inner = rewriteColumns(source, i, renamed);
      out += literal + inner.text;
      literal = "";
      i = inner.end;
    } else if (source[i] === "'" && i + 1 < source.length) {
      literal += source.slice(i, i + 2);
      i += 2;
    } else literal += source[i++];
  }
  if (!nested) {
    const [, at, column] = /^(@?)([^]*)$/.exec(literal)!;
    const next = column.startsWith("#") ? undefined : renamed(column.replace(/'([^])/g, "$1").toLowerCase());
    if (next !== undefined) literal = at + next.replace(/[[\]#']/g, "'$&");
  }
  return { text: `${out}${literal}]`, end: i + 1 };
}

/**
 * Rewrites a formula: the names of sheets, tables, columns and cells follow
 * their renaming, and the text inside string literals goes through `rules`
 * (when given). Everything else, cell references and function names, is left as
 * it was, so the formula still computes.
 */
export function rewriteFormula(
  formula: string,
  renames: Map<string, string>,
  rules: Rule[] | null,
  tally: Tally,
  references: References = NO_REFERENCES,
): string {
  const { names, columns, linked } = references;
  if (renames.size === 0 && !rules && names.size === 0 && columns.size === 0 && linked.size === 0) return formula;
  /** "Sheet", or "First:Last" for a range of sheets; null when no name changes. */
  const renameSheet = (name: string, among: Map<string, string> | undefined): string | null => {
    if (!among) return null;
    const parts = name.split(":");
    return parts.some((part) => among.has(part)) ? parts.map((part) => among.get(part) ?? part).join(":") : null;
  };
  let out = "";
  let i = 0;
  let table: string | null = null;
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
      let renamed: string | null = null;
      if (formula[j + 1] === "!") {
        const other = /^\[(\d+)\]([^]*)$/.exec(name);
        renamed = other ? renameSheet(other[2], linked.get(other[1])) : renameSheet(name, renames);
        if (other && renamed !== null) renamed = `[${other[1]}]${renamed}`;
      }
      out += renamed !== null ? quoteSheet(renamed) : formula.slice(i, j + 1);
      i = j + 1;
    } else if (c === "[") {
      // A sheet of another workbook, `[1]Sheet!A1`, or the columns of a table.
      const other = /^\[(\d+)\]([\p{L}\p{N}_.:]*)!/u.exec(formula.slice(i, i + 300));
      if (other) {
        const renamed = renameSheet(other[2], linked.get(other[1]));
        out += renamed !== null ? `${quoteSheet(`[${other[1]}]${renamed}`)}!` : other[0];
        i += other[0].length;
      } else {
        const own = table === null ? [...columns.values()] : [columns.get(table)];
        const { text, end } = rewriteColumns(formula, i, (column) => {
          for (const map of own) if (map?.has(column)) return map.get(column);
          return undefined;
        });
        out += text;
        i = end;
      }
    } else if (/[\p{L}_\\]/u.test(c) && (i === 0 || !/[\p{L}\p{N}_.]/u.test(formula[i - 1]))) {
      let j = i;
      while (j < formula.length && /[\p{L}\p{N}_.\\]/u.test(formula[j])) j++;
      const range = /^:[\p{L}\p{N}_.]+(?=!)/u.exec(formula.slice(j, j + 300));
      const asRange = range ? renameSheet(formula.slice(i, j) + range[0], renames) : null;
      if (range && asRange !== null) {
        out += quoteSheet(asRange);
        i = j + range[0].length;
        continue;
      }
      const word = formula.slice(i, j);
      if (formula[j] === "!") {
        const renamed = renames.get(word);
        out += renamed !== undefined ? quoteSheet(renamed) : word;
      } else out += names.get(word.toLowerCase()) ?? word;
      table = formula[j] === "[" ? word.toLowerCase() : null;
      i = j;
      continue;
    } else {
      out += c;
      i++;
    }
    table = null;
  }
  return out;
}

/** Every renaming, and what is needed to apply it. */
type Context = {
  rules: Rule[];
  /** For sheet names, which lose the brackets of a marker. */
  sheetRules: Rule[];
  tally: Tally;
  sheets: Map<string, string>;
  names: Identifiers;
  references: References;
};

const formulaIn = (context: Context, formula: string, literals = true) =>
  rewriteFormula(formula, context.sheets, literals ? context.rules : null, context.tally, context.references);

/** New names for these sheets, valid and distinct. */
function sheetRenames(names: string[], rules: Rule[], tally: Tally): Map<string, string> {
  const renames = new Map<string, string>();
  const taken = new Set(names.map((name) => name.toLowerCase()));
  names.forEach((name, index) => {
    const rewritten = rewriteValue(name, rules, tally);
    if (rewritten === name) return;
    taken.delete(name.toLowerCase());
    renames.set(name, distinct(cleanSheetName(rewritten) || `Sheet${index + 1}`, taken, 31, (n) => ` (${n})`));
  });
  return renames;
}

/** Renames the sheets of this workbook, and of those it links to. */
function renameSheets(pkg: OfficePackage, context: Context): void {
  const all = sheets(pkg);
  context.sheets = sheetRenames(all.map((sheet) => sheet.name), context.sheetRules, context.tally);
  for (const sheet of all) {
    const name = context.sheets.get(sheet.name);
    if (name !== undefined) setAttr(sheet.element, "name", name);
  }
  // Formulas number the other workbooks in the order the workbook lists them.
  const rels = pkg.rels(workbookPath(pkg));
  const listed = elements(workbook(pkg), "externalReference").map(
    (element) => rels.find((rel) => rel.id === getAttr(element, "r:id"))?.path ?? "",
  );
  for (const path of linkedParts(pkg)) {
    const names = elements(pkg.xml(path)!, "sheetName");
    const renames = sheetRenames(names.map((element) => getAttr(element, "val") ?? ""), context.sheetRules, context.tally);
    for (const element of names) setAttr(element, "val", renames.get(getAttr(element, "val") ?? "") ?? getAttr(element, "val") ?? "");
    if (listed.includes(path)) context.references.linked.set(String(listed.indexOf(path) + 1), renames);
  }
}

const linkedParts = (pkg: OfficePackage) => pkg.partsOfType("/externalLink", /^xl\/externalLinks\/externalLink\d*\.xml$/);
const tableParts = (pkg: OfficePackage) => pkg.partsOfType("/table", /^xl\/tables\/table\d*\.xml$/);
const slicerParts = (pkg: OfficePackage) => pkg.paths(/^xl\/(slicers|slicerCaches|timelines|timelineCaches)\/[^/]+\.xml$/);

const localName = (element: XElement) => element.name.slice(element.name.indexOf(":") + 1);

/** Tables, defined names and slicers: names the formulas and other parts refer to. */
function renameIdentifiers(pkg: OfficePackage, context: Context): void {
  const holders: [XElement, string][] = [];
  const add = (element: XElement, name: string) => {
    if (getAttr(element, name)) holders.push([element, name]);
  };
  for (const name of elements(workbook(pkg), "definedName")) {
    if (!/^_xl/i.test(getAttr(name, "name") ?? "")) add(name, "name");
  }
  for (const path of linkedParts(pkg)) for (const name of elements(pkg.xml(path)!, "definedName")) add(name, "name");
  for (const path of tableParts(pkg)) {
    add(pkg.xml(path)!.root, "name");
    add(pkg.xml(path)!.root, "displayName");
  }
  for (const path of slicerParts(pkg)) {
    for (const element of descendants(pkg.xml(path)!)) {
      if (/^(slicer|timeline)(CacheDefinition)?$/.test(localName(element))) {
        add(element, "name");
        add(element, "cache");
      }
    }
  }
  for (const path of drawingParts(pkg)) {
    for (const element of descendants(pkg.xml(path)!)) if (/:(slicer|timeslicer)$/.test(element.name)) add(element, "name");
  }
  for (const path of sheetPaths(pkg)) {
    for (const range of elements(pkg.xml(path)!, "protectedRange")) add(range, "name");
  }
  context.names = new Identifiers(holders.map(([element, name]) => getAttr(element, name)!), context.rules, context.tally);
  for (const [element, name] of holders) setAttr(element, name, context.names.rename(getAttr(element, name)!));
  context.references.names = context.names.renamed;
}

/** A header cell that must be given the exact name its column took. */
type Header = { sheet: string; cell: string; name: string };

/**
 * Column names must stay distinct, and equal to the header cells above them.
 * Two values sharing a marker would break the table, so the second one is
 * numbered, and its cell with it.
 */
function renameColumns(pkg: OfficePackage, context: Context): Header[] {
  const headers: Header[] = [];
  const sheetOf = new Map<string, string>();
  for (const { source, rels } of pkg.allRels()) {
    for (const rel of rels) if (rel.path && rel.type.endsWith("/table")) sheetOf.set(rel.path, source);
  }
  for (const path of tableParts(pkg)) {
    const doc = pkg.xml(path)!;
    const columns = elements(doc, "tableColumn");
    const names = columns.map((column) => getAttr(column, "name") ?? "");
    const taken = new Set(names.map((name) => name.toLowerCase()));
    const renames = new Map<string, string>();
    const start = /^\$?([A-Z]+)\$?(\d+)/.exec(getAttr(doc.root, "ref") ?? "");
    columns.forEach((column, index) => {
      const before = names[index];
      const rewritten = rewriteEncoded(before, EXCEL_CODEC, context.rules, context.tally);
      if (rewritten === before) return;
      taken.delete(before.toLowerCase());
      const name = distinct(rewritten || `Column${index + 1}`, taken, 255, (n) => ` ${n}`);
      setAttr(column, "name", name);
      renames.set(before.replace(/_x000a_/gi, "\n").toLowerCase(), name);
      const sheet = sheetOf.get(path);
      if (name === rewritten || !sheet || !start || getAttr(doc.root, "headerRowCount") === "0") return;
      headers.push({ sheet, cell: `${columnName(columnIndex(start[1]) + index)}${start[2]}`, name });
    });
    if (renames.size === 0) continue;
    // Formulas are read before the table names in them are replaced.
    for (const [before, after] of [["", getAttr(doc.root, "displayName") ?? ""], ...context.names.renamed]) {
      if (after === getAttr(doc.root, "displayName")) context.references.columns.set((before || after).toLowerCase(), renames);
    }
  }
  return headers;
}

/** Elements whose text is a formula, wherever Excel keeps them. */
const FORMULAS = ["f", "formula", "formula1", "formula2", "xm:f", "definedName", "calculatedColumnFormula", "totalsRowFormula", "oldFormula"];
/** Chart references hold no literals worth rewriting, just names. */
const CHART_FORMULAS = ["c:f", "cx:f"];
const FORMULA_ATTRIBUTES = ["textlink", "fmlaLink", "fmlaRange", "fmlaGroup", "fmlaTxbx", "refersTo"];

function rewriteFormulas(doc: XDocument, context: Context): void {
  for (const element of descendants(doc)) {
    const isChart = CHART_FORMULAS.includes(element.name);
    if (isChart || FORMULAS.includes(element.name) || /^x:Fmla/.test(element.name)) {
      const before = ownText(element);
      const after = formulaIn(context, before, !isChart);
      if (after !== before) setText(element, after);
    }
    for (const name of FORMULA_ATTRIBUTES) {
      const value = getAttr(element, name);
      if (value) setAttr(element, name, formulaIn(context, value));
    }
    if (element.name === "worksheetSource" || element.name === "dataRef") {
      const sheet = context.sheets.get(getAttr(element, "sheet") ?? "");
      if (sheet !== undefined) setAttr(element, "sheet", sheet);
      const name = context.names.renamed.get((getAttr(element, "name") ?? "").toLowerCase());
      if (name !== undefined) setAttr(element, "name", name);
    }
  }
}

// ---------------------------------------------------------------------------
// Cells

function inlineString(text: string): XElement {
  return createElement("is", [], [createElement("t", [["xml:space", "preserve"]], text)]);
}

/** Turns a cell into an inline string holding `text`. */
function makeInline(cell: XElement, text: string): void {
  for (const child of children(cell)) if (["f", "v", "is"].includes(child.name)) removeNode(child);
  setAttr(cell, "t", "inlineStr");
  const is = inlineString(text);
  is.parent = cell;
  cell.children.push(is);
}

function rewriteCells(doc: XDocument, context: Context, options: CleanOptions): void {
  const { rules, tally } = context;
  for (const cell of elements(doc, "c")) {
    const type = getAttr(cell, "t") ?? "n";
    let formula: XElement | undefined = children(cell, "f")[0];
    const value = children(cell, "v")[0];
    if (formula && options.flattenFormulas) {
      removeNode(formula);
      formula = undefined;
      if (type === "str" && value) {
        makeInline(cell, rewriteValue(ownText(value), rules, tally));
        continue;
      }
    }
    if (type === "inlineStr") {
      const is = children(cell, "is")[0];
      if (is) rewriteParagraphs({ children: [is], root: is }, ["t"], ["is", "rPh"], rules, tally);
    } else if (type === "str" && value) {
      // The cached result of a formula; Excel recomputes it, but the file keeps it.
      const before = ownText(value);
      const after = rewriteValue(before, rules, tally);
      if (after !== before) setText(value, after);
    } else if ((type === "n" || type === "d") && value) {
      const after = rewriteWhole(ownText(value), rules, tally);
      if (after === null) continue;
      if (formula) {
        setAttr(cell, "t", "str");
        setText(value, after);
      } else makeInline(cell, after);
    }
  }
}

// ---------------------------------------------------------------------------

const SHEET_TEXT: FreeText = {
  hyperlink: ["display", "tooltip"],
  dataValidation: ["prompt", "promptTitle", "error", "errorTitle"],
  "x14:dataValidation": ["prompt", "promptTitle", "error", "errorTitle"],
  filter: ["val"],
  customFilter: ["val"],
  cfRule: ["text"],
  "x14:cfRule": ["text"],
  scenario: ["name", "user", "comment"],
  inputCells: ["val"],
  control: ["name"],
  webPublishItem: ["title", "destinationFile"],
  tableColumn: ["totalsRowLabel"],
  table: ["comment"],
  definedName: ["comment", "description", "help", "statusBar", "customMenu"],
  customWorkbookView: ["name"],
  fileSharing: ["userName"],
  "a:theme": ["name"],
  "a:clrScheme": ["name"],
  "a:fontScheme": ["name"],
  "a:fmtScheme": ["name"],
};
const PAGE_TEXT = ["oddHeader", "oddFooter", "evenHeader", "evenFooter", "firstHeader", "firstFooter"];

function rewriteSheet(doc: XDocument, context: Context, options: CleanOptions): void {
  const { rules, tally } = context;
  rewriteCells(doc, context, options);
  rewriteFormulas(doc, context);
  for (const name of PAGE_TEXT) {
    for (const element of elements(doc, name)) rewriteEveryText({ children: [element], root: element }, rules, tally);
  }
  rewriteFreeText(doc, SHEET_TEXT, rules, tally);
  // Links to a place in the workbook name the sheet they lead to.
  for (const link of elements(doc, "hyperlink")) {
    const location = getAttr(link, "location");
    if (location) setAttr(link, "location", formulaIn(context, location, false));
  }
}

/** Comment boxes, buttons and page-header pictures, drawn in Excel's older format. */
function rewriteLegacyDrawing(pkg: OfficePackage, path: string, context: Context): void {
  const { rules, tally } = context;
  const doc = pkg.tryXml(path);
  if (!doc) {
    // Not always well-formed: read it as Excel does, as loose HTML.
    const raw = new TextDecoder().decode(pkg.files.get(path)!);
    const after = raw.replace(/>[^<>]+(?=<)|"[^"<>]*"/g, (piece) =>
      /^"(?:urn:|https?:\/\/schemas)/.test(piece) ? piece : piece[0] + rewriteEncoded(piece.slice(1), HTML_CODEC, rules, tally),
    );
    if (after !== raw) pkg.files.set(path, new TextEncoder().encode(after));
    return;
  }
  rewriteVml(doc, rules, tally);
  rewriteFormulas(doc, context);
  for (const box of elements(doc, "v:textbox")) rewriteEveryText({ children: [box], root: box }, rules, tally);
}

const vmlParts = (pkg: OfficePackage) => pkg.paths(/^xl\/.*\.vml$/);

/** Pivot tables keep their own copy of the source data. */
function rewritePivotCache(doc: XDocument, context: Context): void {
  const { rules, tally } = context;
  let removedNumber = false;
  const taken = new Set<string>();
  for (const element of [...descendants(doc)]) {
    if (element.name === "cacheField") {
      const name = getAttr(element, "name") ?? "";
      setAttr(element, "name", distinct(rewriteValue(name, rules, tally), taken, 255, (n) => ` ${n}`));
    } else if (element.name === "s") {
      const value = getAttr(element, "v");
      if (value !== undefined) setAttr(element, "v", rewriteValue(value, rules, tally));
    } else if (element.name === "n" || element.name === "d") {
      // A figure cannot become text here: it is left out, and recomputed on opening.
      if (rewriteWhole(getAttr(element, "v") ?? "", rules, tally) === null) continue;
      element.name = "m";
      element.written = element.written?.replace(/[nd]$/, "m") ?? null;
      removeAttr(element, "v");
      const items = closest(element, ["sharedItems"]);
      if (items) setAttr(items, "containsBlank", "1");
      removedNumber = true;
    } else if (element.name === "sharedItems") {
      for (const name of ["minValue", "maxValue", "minDate", "maxDate"]) {
        if (rewriteWhole(getAttr(element, name) ?? "", rules, tally) !== null) removeAttr(element, name);
      }
    }
  }
  rewriteAttributes(doc, ["caption", "refreshedBy", "uniqueName"], rules, tally);
  rewriteFormulas(doc, context);
  if (removedNumber && doc.root.name === "pivotCacheDefinition") setAttr(doc.root, "refreshOnLoad", "1");
}

const PIVOT_TEXT = [
  "name", "caption", "n", "tag", "dataCaption", "grandTotalCaption", "errorCaption", "missingCaption",
  "rowHeaderCaption", "colHeaderCaption", "description", "stringValue1", "stringValue2", "subtotalCaption",
];

function rewriteLinkedBook(doc: XDocument, context: Context): void {
  const loosely = (element: XElement) => rewriteLoosely({ children: [element], root: element }, context.rules, context.tally);
  for (const child of children(doc.root)) {
    if (child.name !== "externalBook") loosely(child);
    else for (const part of children(child)) if (part.name === "sheetDataSet") loosely(part);
  }
  rewriteFormulas(doc, context);
}

function rewriteStyles(doc: XDocument, { rules, tally }: Context): void {
  const styles = elements(doc, "cellStyle").filter((style) => getAttr(style, "builtinId") === undefined);
  const taken = new Set(elements(doc, "cellStyle").map((style) => (getAttr(style, "name") ?? "").toLowerCase()));
  for (const style of styles) {
    const before = getAttr(style, "name") ?? "";
    const after = rewriteValue(before, rules, tally);
    if (after !== before) setAttr(style, "name", distinct(after, taken, 255, (n) => ` ${n}`));
  }
  // Number formats may show fixed words, between quotes.
  for (const format of elements(doc, "numFmt")) {
    const before = getAttr(format, "formatCode") ?? "";
    const after = before.replace(/"([^"]*)"/g, (_, text: string) => `"${rewriteValue(text, rules, tally).replace(/"/g, "")}"`);
    if (after !== before) setAttr(format, "formatCode", after);
  }
}

/** `[Book.xlsx]Sheet!PivotTable1`, the pivot table a chart draws. */
function rewritePivotSource(doc: XDocument, context: Context): void {
  for (const source of elements(doc, "c:pivotSource")) {
    for (const name of children(source, "c:name")) {
      const match = /^(?:\[([^\]]*)\])?(.*)!([^!]*)$/.exec(ownText(name));
      if (!match) continue;
      const value = (text: string) => rewriteValue(text, context.rules, context.tally);
      const book = match[1] === undefined ? "" : `[${cleanSheetName(value(match[1]))}]`;
      setText(name, `${book}${context.sheets.get(match[2]) ?? match[2]}!${value(match[3])}`);
    }
  }
}

// ---------------------------------------------------------------------------

function removeComments(pkg: OfficePackage): void {
  // The comment boxes are drawn by a VML part the sheet points at.
  for (const { path, doc } of worksheetDocs(pkg)) {
    const rels = pkg.rels(path);
    if (!rels.some((rel) => /\/comments$/.test(rel.type))) continue;
    const drawn = new Set(elements(doc, "legacyDrawing").map((element) => getAttr(element, "r:id")));
    for (const rel of rels) {
      if (rel.path && rel.type.endsWith("/vmlDrawing") && drawn.has(rel.id)) {
        pkg.dropReferences(pkg.removePart(rel.path), ["legacyDrawing"]);
      }
    }
  }
  for (const path of [...commentParts(pkg), ...threadParts(pkg), ...personParts(pkg)]) pkg.removePart(path);
}

function removePictures(pkg: OfficePackage): void {
  pictureAnchors(pkg).forEach(removeNode);
  for (const path of sheetPaths(pkg)) {
    const doc = pkg.xml(path)!;
    elements(doc, "picture").forEach(removeNode);
    for (const drawing of elements(doc, "legacyDrawingHF")) {
      const target = pkg.rels(path).find((rel) => rel.id === getAttr(drawing, "r:id"))?.path;
      if (target) pkg.removePart(target);
      removeNode(drawing);
    }
  }
  for (const path of [...drawingParts(pkg), ...vmlParts(pkg), ...pkg.paths(/^xl\/(charts|diagrams)\/[^/]+\.xml$/)]) {
    const doc = pkg.tryXml(path);
    if (doc) removePictureFills(doc);
  }
}

/** Embedded documents, with the shapes and previews that stood for them. */
function removeEmbedded(pkg: OfficePackage): void {
  const shapes = new Set<string>();
  for (const path of sheetPaths(pkg)) {
    for (const objects of elements(pkg.xml(path)!, "oleObjects")) {
      for (const object of elements(objects, "oleObject")) shapes.add(`_x0000_s${getAttr(object, "shapeId")}`);
      removeNode(closest(objects, ["mc:AlternateContent"]) ?? objects);
    }
  }
  for (const path of vmlParts(pkg)) {
    const doc = pkg.tryXml(path);
    if (!doc) continue;
    for (const shape of elements(doc, "v:shape")) {
      if (shapes.has(getAttr(shape, "id") ?? "") || shapes.has(getAttr(shape, "o:spid") ?? "")) removeNode(shape);
    }
  }
  for (const path of drawingParts(pkg)) {
    for (const link of [...descendants(pkg.xml(path)!)]) {
      if (localName(link) !== "compatExt" || !shapes.has(getAttr(link, "spid") ?? "")) continue;
      const anchor = closest(link, DRAWING_ANCHORS);
      if (anchor) removeNode(closest(anchor, ["mc:AlternateContent"]) ?? anchor);
    }
  }
  for (const path of pkg.paths(/^xl\/(embeddings|activeX)\//)) {
    pkg.dropReferences(pkg.removePart(path), ["control", "c:externalData"]);
  }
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
  for (const path of commentParts(pkg)) {
    for (const author of elements(pkg.xml(path)!, "author")) setText(author, "");
  }
  for (const path of personParts(pkg)) {
    for (const person of elements(pkg.xml(path)!, "person")) {
      setAttr(person, "displayName", "");
      for (const name of ["userId", "providerId"]) removeAttr(person, name);
    }
  }
  for (const path of pivotCaches(pkg)) removeAttr(pkg.xml(path)!.root, "refreshedBy");
  // Who changed what in a shared workbook, and the names of printers.
  for (const path of pkg.paths(/^xl\/revisions\//)) pkg.removePart(path);
  for (const path of pkg.paths(/^xl\/printerSettings\//)) {
    for (const { source, id } of pkg.removePart(path)) {
      const doc = pkg.tryXml(source);
      if (!doc) continue;
      for (const setup of elements(doc, "pageSetup")) if (getAttr(setup, "r:id") === id) removeAttr(setup, "r:id");
    }
  }
}

const pivotCaches = (pkg: OfficePackage) => pkg.paths(/^xl\/pivotCache\/pivotCache(Definition|Records)\d*\.xml$/);

/** Parts with a treatment of their own, or none of the user's text. */
const NOT_LOOSE = /^(docProps|package|_rels)\/|(^|\/)_rels\/|^\[Content_Types\]|^customXml\/itemProps|\/calcChain\.xml$/;

export function processXlsx(
  pkg: OfficePackage,
  rules: Rule[],
  options: CleanOptions,
  tally: Tally,
  restoring = false,
): void {
  if (options.removeComments) removeComments(pkg);
  if (options.removeEmbedded) removeEmbedded(pkg);
  if (options.removeImages) removePictures(pkg);
  if (options.removeImages || options.removeMetadata) removeThumbnail(pkg);
  if (options.removeMetadata) stripPersonalData(pkg);

  // On the way back, a sheet called "ANON_2" stands for the marker "[ANON_2]".
  const bare = rules
    .map((rule) => ({ ...rule, find: cleanSheetName(rule.find), wholeWord: true }))
    .filter((rule, index) => rule.find.length > 0 && rule.find !== rules[index].find);
  const context: Context = {
    rules,
    sheetRules: restoring ? [...rules, ...bare] : rules,
    tally,
    sheets: new Map(),
    names: new Identifiers([], rules, tally),
    references: { names: new Map(), columns: new Map(), linked: new Map() },
  };
  renameSheets(pkg, context);
  renameIdentifiers(pkg, context);
  const headers = renameColumns(pkg, context);

  const handled = new Set<string>();
  /** Each part once, by the first treatment that claims it. */
  const each = (paths: string[], treat: (doc: XDocument) => void) => {
    for (const path of paths) {
      if (handled.has(path)) continue;
      handled.add(path);
      const doc = pkg.tryXml(path);
      if (doc) treat(doc);
    }
  };
  each(pkg.partsOfType("/sharedStrings", /^xl\/sharedStrings\.xml$/), (doc) =>
    rewriteParagraphs(doc, ["t"], ["si", "rPh"], rules, tally),
  );
  each(sheetPaths(pkg), (doc) => rewriteSheet(doc, context, options));
  for (const { sheet, cell, name } of headers) {
    const target = elements(pkg.xml(sheet)!, "c").find((c) => getAttr(c, "r") === cell);
    if (target) makeInline(target, name.replace(/_x000a_/gi, "\n"));
  }
  if (options.flattenFormulas) for (const path of pkg.partsOfType("/calcChain", /^xl\/calcChain\.xml$/)) pkg.removePart(path);
  each([workbookPath(pkg)], (doc) => {
    rewriteFormulas(doc, context);
    rewriteFreeText(doc, SHEET_TEXT, rules, tally);
    if (!options.removeMetadata) rewriteAttributes(doc, ["url"], rules, tally);
  });
  each(commentParts(pkg), (doc) => {
    rewriteParagraphs(doc, ["t"], ["text", "rPh"], rules, tally);
    for (const author of elements(doc, "author")) rewriteEveryText({ children: [author], root: author }, rules, tally);
  });
  each(threadParts(pkg), (doc) => {
    for (const text of elements(doc, "text")) {
      const before = ownText(text);
      rewriteEveryText({ children: [text], root: text }, rules, tally);
      // Mentions point at characters that have moved.
      if (ownText(text) !== before && text.parent) children(text.parent, "mentions").forEach(removeNode);
    }
  });
  each(personParts(pkg), (doc) => rewriteAttributes(doc, ["displayName", "userId"], rules, tally));
  each([...drawingParts(pkg), ...pkg.paths(/^xl\/(charts\/chart\d*|diagrams\/(data|drawing)\d*)\.xml$/)], (doc) => {
    rewritePivotSource(doc, context);
    rewriteChart(doc, rules, tally);
    rewriteFormulas(doc, context);
  });
  each(pivotCaches(pkg), (doc) => rewritePivotCache(doc, context));
  each(pkg.paths(/^xl\/pivotTables\/pivotTable\d*\.xml$/), (doc) => {
    rewriteAttributes(doc, PIVOT_TEXT, rules, tally);
    rewriteFormulas(doc, context);
  });
  each(tableParts(pkg), (doc) => {
    rewriteFormulas(doc, context);
    rewriteFreeText(doc, SHEET_TEXT, rules, tally);
  });
  each(linkedParts(pkg), (doc) => rewriteLinkedBook(doc, context));
  each(pkg.partsOfType("/styles", /^xl\/styles\.xml$/), (doc) => rewriteStyles(doc, context));
  each(pkg.partsOfType("/theme", /^xl\/theme\/theme\d*\.xml$/), (doc) => rewriteFreeText(doc, SHEET_TEXT, rules, tally));
  for (const path of vmlParts(pkg)) rewriteLegacyDrawing(pkg, path, context);
  // Whatever else the file holds: connections, slicers, custom XML…
  each(pkg.paths(/\.xml$/).filter((path) => !NOT_LOOSE.test(path)), (doc) => {
    rewriteFormulas(doc, context);
    rewriteLoosely(doc, rules, tally);
  });
  for (const { rels } of pkg.allRels()) {
    for (const rel of rels) {
      if (rel.target.startsWith("#")) setAttr(rel.element, "Target", `#${formulaIn(context, rel.target.slice(1), false)}`);
    }
  }
  rewriteExternalTargets(pkg, rules, tally);

  if (!options.removeMetadata) rewriteMetadata(pkg, rules, tally);
  if (options.removeImages || options.removeEmbedded) pkg.collectImages();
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

function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Excel's last column; a cell past it is a broken reference, not a reason to write a million tabs. */
const MAX_COLUMNS = 16384;

/** Every sheet as tab-separated rows, under its name. */
export function xlsxText(pkg: OfficePackage, limit: number): string {
  const shared = pkg.partsOfType("/sharedStrings", /^xl\/sharedStrings\.xml$/).flatMap((path) =>
    elements(pkg.xml(path)!, "si").map((si) =>
      [...descendants(si)]
        .filter((element) => element.name === "t" && closest(element, ["rPh"]) === null)
        .map(ownText)
        .join(""),
    ),
  );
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
        while (index < MAX_COLUMNS && cells.length < index) cells.push("");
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
