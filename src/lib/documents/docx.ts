import type { Rule } from "../types.ts";
import { URL_CODEC, rewriteEncoded } from "./encoded.ts";
import {
  Identifiers,
  distinct,
  externalTargets,
  fileName,
  finding,
  metadataDetails,
  paragraphLines,
  mediaFiles,
  removeMetadata,
  removePictureFills,
  removeThumbnail,
  rewriteAltText,
  rewriteAttributes,
  rewriteChart,
  rewriteDrawingText,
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
  type Placeholders,
} from "./common.ts";
import { DocumentError, type OfficePackage } from "./package.ts";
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
  replaceNode,
  setAttr,
  setText,
  unwrap,
  type XDocument,
  type XElement,
} from "./xml.ts";

/** Parts that hold the document's own text, as WordprocessingML paragraphs. */
const CONTENT = /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments|glossary\/document)\.xml$/;
const CONTENT_TYPES = ["/header", "/footer", "/footnotes", "/endnotes", "/comments", "/glossaryDocument"];
const CHARTS = /^word\/charts\/chart\d*\.xml$/;
const DIAGRAMS = /^word\/diagrams\/(data|drawing)\d*\.xml$/;
/** Parts of no particular structure; `itemProps` only names schemas. */
const LOOSE = /^word\/charts\/chartEx\d*\.xml$|^(?!word\/|docProps\/|package\/|_rels\/|\[Content_Types\]|customXml\/itemProps).*\.xml$/;
const COMMENT_PARTS = /^word\/(comments|commentsExtended|commentsIds|commentsExtensible)\.xml$/;

/** Text Word keeps in attributes: form fields, content controls, table descriptions… */
const FREE_TEXT: FreeText = {
  "w:alias": ["w:val"],
  "w:tag": ["w:val"],
  "w:dropDownList": ["w:lastValue"],
  "w:comboBox": ["w:lastValue"],
  "w:listItem": ["w:displayText", "w:value"],
  "w:listEntry": ["w:val"],
  "w:helpText": ["w:val"],
  "w:statusText": ["w:val"],
  "w:default": ["w:val"],
  "w:permStart": ["w:ed"],
  "w:tblCaption": ["w:val"],
  "w:tblDescription": ["w:val"],
  "w:description": ["w:val"],
  "w:caption": ["w:name"],
  "w:control": ["w:name"],
  "w:lvlText": ["w:val"],
  "w:aliases": ["w:val"],
  "w:fldSimple": ["w:instr"],
  "w:hyperlink": ["w:tooltip"],
  "a:theme": ["name"],
  "a:clrScheme": ["name"],
  "a:fontScheme": ["name"],
  "a:fmtScheme": ["name"],
};

/** Refuses what is not a Word document rather than hand it back untouched. */
export function checkDocx(pkg: OfficePackage): void {
  const main = pkg.xml(pkg.mainPart("word/document.xml"));
  if (!main) throw new DocumentError("corrupt");
  if (main.root.name !== "w:document" || children(main.root, "w:body").length === 0) throw new DocumentError("unknown");
}

function contentParts(pkg: OfficePackage): XDocument[] {
  const paths = new Set([pkg.mainPart("word/document.xml"), ...pkg.paths(CONTENT)]);
  for (const type of CONTENT_TYPES) for (const path of pkg.partsOfType(type)) paths.add(path);
  return [...paths].map((path) => pkg.xml(path)!).filter(Boolean);
}

/** Every XML part of the document itself: styles, settings, numbering… */
const wordParts = (pkg: OfficePackage) => pkg.paths(/^word\/.*\.xml$/).map((path) => pkg.xml(path)!);

const isPicture = (element: XElement) =>
  (element.name === "w:drawing" &&
    (hasDescendant(element, ["pic:pic"]) ||
      // A text box with a picture behind it keeps its text; only the fill goes.
      (hasDescendant(element, ["a:blip"]) && !hasDescendant(element, ["w:txbxContent"])))) ||
  (element.name === "w:pict" && hasDescendant(element, ["v:imagedata"]) && !hasDescendant(element, ["v:textbox"]));

/** Inside an `mc:Fallback`, a picture repeats one already counted in its `mc:Choice`. */
const inFallback = (element: XElement) => closest(element, ["mc:Fallback"]) !== null;

function isOff(element: XElement | undefined): boolean {
  const value = element && getAttr(element, "w:val");
  return value === "0" || value === "false" || value === "off";
}

type HiddenStyles = { byId: Map<string, boolean>; paragraph: boolean; everywhere: boolean };

/** Which styles hide their text, directly or through the style they are based on. */
function hiddenStyles(pkg: OfficePackage): HiddenStyles {
  const result: HiddenStyles = { byId: new Map(), paragraph: false, everywhere: false };
  const declared = new Map<string, { hides: boolean | null; base: string | null }>();
  const vanishOf = (props: XElement | undefined): boolean | null => {
    const vanish = props && children(props, "w:vanish")[0];
    return vanish ? !isOff(vanish) : null;
  };
  let defaultParagraph: string | null = null;
  for (const path of pkg.partsOfType("/styles", /^word\/styles\.xml$/)) {
    const doc = pkg.xml(path)!;
    for (const defaults of elements(doc, "w:rPrDefault")) {
      if (vanishOf(children(defaults, "w:rPr")[0])) result.everywhere = true;
    }
    for (const style of elements(doc, "w:style")) {
      const id = getAttr(style, "w:styleId") ?? "";
      const base = children(style, "w:basedOn")[0];
      declared.set(id, { hides: vanishOf(children(style, "w:rPr")[0]), base: (base && getAttr(base, "w:val")) ?? null });
      if (getAttr(style, "w:type") === "paragraph" && /^(1|true|on)$/.test(getAttr(style, "w:default") ?? "")) defaultParagraph = id;
    }
  }
  for (const id of declared.keys()) {
    const seen = new Set<string>();
    let current: string | null = id;
    let hides: boolean | null = null;
    while (current !== null && hides === null && !seen.has(current)) {
      seen.add(current);
      const style = declared.get(current);
      hides = style?.hides ?? null;
      current = style?.base ?? null;
    }
    result.byId.set(id, hides ?? false);
  }
  if (defaultParagraph !== null) result.paragraph = result.byId.get(defaultParagraph) ?? false;
  return result;
}

/** Hidden runs: invisible in Word, plain text to anyone reading the file. */
function hiddenRuns(doc: XDocument, styles: HiddenStyles): XElement[] {
  const styleOf = (props: XElement | undefined, name: string): string | undefined => {
    const style = props && children(props, name)[0];
    return style && getAttr(style, "w:val");
  };
  return elements(doc, "w:r").filter((run) => {
    const props = children(run, "w:rPr")[0];
    const vanish = props && children(props, "w:vanish")[0];
    if (vanish) return !isOff(vanish);
    if (styles.everywhere) return true;
    const paragraph = closest(run, ["w:p"]);
    const paragraphStyle = styleOf(paragraph ? children(paragraph, "w:pPr")[0] : undefined, "w:pStyle");
    const runStyle = styleOf(props, "w:rStyle");
    const byParagraph = paragraphStyle === undefined ? styles.paragraph : (styles.byId.get(paragraphStyle) ?? false);
    const byRun = runStyle !== undefined && (styles.byId.get(runStyle) ?? false);
    // Word toggles: hidden by both styles means shown.
    return byParagraph !== byRun;
  });
}

const REVISIONS = ["w:ins", "w:del", "w:moveFrom", "w:moveTo"];
const REVISION_MARKS = [
  "w:rPrChange",
  "w:pPrChange",
  "w:sectPrChange",
  "w:tblPrChange",
  "w:tblGridChange",
  "w:trPrChange",
  "w:tcPrChange",
  "w:numberingChange",
  "w:moveFromRangeStart",
  "w:moveFromRangeEnd",
  "w:moveToRangeStart",
  "w:moveToRangeEnd",
  "w:cellIns",
  "w:cellDel",
  "w:cellMerge",
];

/** Revision markers sitting in properties (a deleted paragraph mark, a table row). */
const inProperties = (element: XElement) =>
  element.parent !== null && /^w:(rPr|pPr|trPr|tcPr)$/.test(element.parent.name);

function authors(pkg: OfficePackage): string[] {
  const names = new Set<string>();
  for (const doc of contentParts(pkg)) {
    for (const element of descendants(doc)) {
      const author = getAttr(element, "w:author");
      if (author) names.add(author);
    }
  }
  const people = pkg.xml("word/people.xml");
  if (people) {
    for (const person of elements(people, "w15:person")) {
      const author = getAttr(person, "w15:author");
      if (author) names.add(author);
    }
  }
  return [...names];
}

function attachedTemplate(pkg: OfficePackage): string | null {
  const rel = pkg.rels("word/settings.xml").find((r) => r.type.endsWith("/attachedTemplate"));
  return rel ? rel.target : null;
}

export function inspectDocx(pkg: OfficePackage): Finding[] {
  let images = 0;
  let revisions = 0;
  let hidden = 0;
  const styles = hiddenStyles(pkg);
  for (const doc of contentParts(pkg)) {
    for (const element of descendants(doc)) {
      if (isPicture(element) && !inFallback(element)) images += 1;
      else if (REVISIONS.includes(element.name) && !inProperties(element)) revisions += 1;
    }
    hidden += hiddenRuns(doc, styles).length;
  }
  let comments = 0;
  for (const path of pkg.partsOfType("/comments", /^word\/comments\.xml$/)) comments += elements(pkg.xml(path)!, "w:comment").length;
  const metadata = metadataDetails(pkg);
  for (const author of authors(pkg)) metadata.push(["author", author]);
  const template = attachedTemplate(pkg);
  if (template) metadata.push(["attachedTemplate", template]);
  const embedded = pkg.paths(/^word\/embeddings\//);
  return [
    ...finding("images", Math.max(images, mediaFiles(pkg).length)),
    ...finding("comments", comments),
    ...finding("revisions", revisions),
    ...finding("hiddenText", hidden),
    ...finding(
      "embedded",
      embedded.length,
      embedded.map((path) => ["file", fileName(path)]),
    ),
    ...finding("metadata", metadata.length, metadata),
    ...thumbnailFinding(pkg),
    ...finding("macros", pkg.paths(/vbaProject\.bin$/).length),
    ...finding(
      "externalLinks",
      externalTargets(pkg, "/oleObject").length,
      externalTargets(pkg, "/oleObject").map((target) => ["file", target]),
    ),
  ];
}

/** A run of plain text, put where something was removed. */
function placeholderText(text: string): XElement {
  return createElement("w:t", [["xml:space", "preserve"]], text);
}

function acceptRevisions(doc: XDocument): void {
  for (const element of [...descendants(doc)]) {
    if (!element.parent) continue; // went away with an ancestor
    const marker = inProperties(element);
    switch (element.name) {
      case "w:del":
        if (marker && element.parent.name === "w:trPr") {
          const row = closest(element, ["w:tr"]);
          if (row) removeNode(row);
        } else removeNode(element);
        break;
      case "w:moveFrom":
        removeNode(element);
        break;
      case "w:ins":
      case "w:moveTo":
        if (marker) removeNode(element);
        else unwrap(element);
        break;
      default:
        if (REVISION_MARKS.includes(element.name)) removeNode(element);
    }
  }
}

function removeCommentAnchors(doc: XDocument): void {
  for (const element of [...descendants(doc)]) {
    if (element.name === "w:commentRangeStart" || element.name === "w:commentRangeEnd") removeNode(element);
    else if (element.name === "w:commentReference") {
      const run = element.parent;
      removeNode(element);
      // A run left with nothing but its formatting is an empty shell.
      if (run && run.name === "w:r" && children(run).every((child) => child.name === "w:rPr")) removeNode(run);
    }
  }
}

function removePictures(doc: XDocument, label: string): void {
  for (const element of [...descendants(doc)]) {
    if (element.parent && isPicture(element)) replaceNode(element, [placeholderText(label)]);
  }
}

function removeObjects(doc: XDocument, label: string): void {
  for (const element of elements(doc, "w:object")) replaceNode(element, [placeholderText(label)]);
}

/** `xml:space="preserve"`, or Word trims the spaces a replacement starts or ends with. */
function keepSpaces(elementsChanged: XElement[]): void {
  for (const element of elementsChanged) {
    const text = ownText(element);
    if (/^\s|\s$/.test(text)) setAttr(element, "xml:space", "preserve");
  }
}

function stripPersonalSettings(pkg: OfficePackage): void {
  const settings = pkg.xml("word/settings.xml");
  if (settings) {
    for (const name of ["w:rsids", "w:docVars", "w:attachedTemplate", "w:mailMerge"]) {
      for (const element of elements(settings, name)) removeNode(element);
    }
    for (const type of ["/attachedTemplate", "/mailMergeSource", "/mailMergeHeaderSource", "/recipientData"]) {
      pkg.removeRels("word/settings.xml", type);
    }
  }
  pkg.removePart("word/people.xml");
  for (const doc of contentParts(pkg)) {
    for (const element of descendants(doc)) {
      if (getAttr(element, "w:author") !== undefined) setAttr(element, "w:author", "");
      removeAttr(element, "w:initials");
      // Revision session ids tie edits to a machine and a moment.
      for (const [name] of [...element.attrs]) if (/^w:rsid/.test(name)) removeAttr(element, name);
    }
  }
}

function rewritePersonalSettings(pkg: OfficePackage, rules: Rule[], tally: Tally): void {
  const settings = pkg.xml("word/settings.xml");
  if (settings) {
    for (const name of ["w:docVars", "w:mailMerge"]) {
      for (const element of elements(settings, name)) rewriteLoosely({ children: [element], root: element }, rules, tally);
    }
  }
  const people = pkg.xml("word/people.xml");
  if (people) rewriteAttributes(people, ["w15:author", "w15:userId"], rules, tally);
}

const FIELD_CODES = ["w:instrText", "w:delInstrText"];

/** Bookmarks have a name only the file sees; links and fields point at it. */
function renameBookmarks(docs: XDocument[], rules: Rule[], tally: Tally): void {
  const named = docs.flatMap((doc) =>
    [...descendants(doc)].filter(
      (element) => element.name === "w:bookmarkStart" || (element.name === "w:name" && element.parent?.name === "w:ffData"),
    ),
  );
  const attribute = (element: XElement) => (element.name === "w:name" ? "w:val" : "w:name");
  const names = new Identifiers(named.map((element) => getAttr(element, attribute(element)) ?? ""), rules, tally, 40);
  for (const element of named) {
    const name = getAttr(element, attribute(element));
    if (name) setAttr(element, attribute(element), names.rename(name));
  }
  if (names.renamed.size === 0) return;
  const follow = (code: string) =>
    code.replace(/[\p{L}\p{N}_]+/gu, (word) => names.renamed.get(word.toLowerCase()) ?? word);
  for (const doc of docs) {
    for (const element of descendants(doc)) {
      const anchor = getAttr(element, "w:anchor");
      if (anchor !== undefined) setAttr(element, "w:anchor", names.renamed.get(anchor.toLowerCase()) ?? anchor);
      const simple = element.name === "w:fldSimple" ? getAttr(element, "w:instr") : undefined;
      if (simple !== undefined) setAttr(element, "w:instr", follow(simple));
      if (FIELD_CODES.includes(element.name)) {
        const after = follow(ownText(element));
        if (after !== ownText(element)) setText(element, after);
      }
    }
  }
}

/** Styles are referred to by id; their name only has to stay unique. */
function renameStyles(doc: XDocument, rules: Rule[], tally: Tally): void {
  const names = elements(doc, "w:style").flatMap((style) => children(style, "w:name"));
  const taken = new Set(names.map((name) => (getAttr(name, "w:val") ?? "").toLowerCase()));
  for (const name of names) {
    const before = getAttr(name, "w:val") ?? "";
    // Word knows its own styles by these names.
    if (/^(normal|heading \d|toc \d|title|subtitle|default paragraph font|table normal|no list|header|footer|hyperlink)$/i.test(before)) continue;
    const after = rewriteValue(before, rules, tally);
    if (after !== before) setAttr(name, "w:val", distinct(after, taken, 250, (n) => ` ${n}`));
  }
}

export function processDocx(
  pkg: OfficePackage,
  rules: Rule[],
  options: CleanOptions,
  placeholders: Placeholders,
  tally: Tally,
): void {
  if (options.acceptRevisions) for (const doc of contentParts(pkg)) acceptRevisions(doc);
  if (options.removeComments) {
    for (const path of pkg.partsOfType("/comments", COMMENT_PARTS)) pkg.removePart(path);
    for (const doc of contentParts(pkg)) removeCommentAnchors(doc);
  }
  if (options.removeHiddenText) {
    const styles = hiddenStyles(pkg);
    for (const doc of contentParts(pkg)) hiddenRuns(doc, styles).forEach(removeNode);
  }
  if (options.removeImages) {
    for (const doc of contentParts(pkg)) removePictures(doc, placeholders.image);
    for (const doc of wordParts(pkg)) removePictureFills(doc);
  }
  if (options.removeImages || options.removeMetadata) removeThumbnail(pkg);
  if (options.removeEmbedded) {
    for (const doc of contentParts(pkg)) removeObjects(doc, placeholders.object);
    for (const path of pkg.paths(/^word\/(embeddings|activeX)\//)) {
      pkg.dropReferences(pkg.removePart(path), ["c:externalData", "o:OLEObject", "w:control"]);
    }
  }

  const content = contentParts(pkg);
  renameBookmarks(content, rules, tally);
  for (const doc of content) {
    for (const element of descendants(doc)) {
      if (!FIELD_CODES.includes(element.name) || !ownText(element).includes("%")) continue;
      setText(element, rewriteEncoded(ownText(element), URL_CODEC, rules, tally));
    }
    keepSpaces(rewriteParagraphs(doc, ["w:t", "w:delText", "m:t"], ["w:p"], rules, tally));
    keepSpaces(rewriteParagraphs(doc, FIELD_CODES, ["w:p"], rules, tally));
    rewriteDrawingText(doc, rules, tally);
    rewriteAltText(doc, rules, tally);
    rewriteVml(doc, rules, tally);
    if (!options.removeMetadata) rewriteAttributes(doc, ["w:author", "w:initials"], rules, tally);
  }
  for (const doc of new Set([...content, ...wordParts(pkg)])) rewriteFreeText(doc, FREE_TEXT, rules, tally);
  for (const path of pkg.partsOfType("/styles", /^word\/(glossary\/)?styles\.xml$/)) renameStyles(pkg.xml(path)!, rules, tally);
  for (const path of pkg.paths(CHARTS)) rewriteChart(pkg.xml(path)!, rules, tally);
  for (const path of pkg.paths(DIAGRAMS)) rewriteDrawingText(pkg.xml(path)!, rules, tally);
  for (const path of pkg.paths(LOOSE)) {
    const doc = pkg.tryXml(path);
    if (doc) rewriteLoosely(doc, rules, tally);
  }
  rewriteExternalTargets(pkg, rules, tally);

  if (options.removeMetadata) {
    removeMetadata(pkg);
    stripPersonalSettings(pkg);
  } else {
    rewriteMetadata(pkg, rules, tally);
    rewritePersonalSettings(pkg, rules, tally);
  }
  if (options.removeImages || options.removeEmbedded) pkg.collectImages();
}

/** The body text, headers and footers aside, for a quick read before download. */
export function docxText(pkg: OfficePackage): string {
  const doc = pkg.xml(pkg.mainPart("word/document.xml"));
  if (!doc) return "";
  return paragraphLines(doc, ["w:t", "m:t"], "w:p").join("\n");
}
