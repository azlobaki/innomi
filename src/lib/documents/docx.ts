import type { Rule } from "../types.ts";
import {
  externalTargets,
  finding,
  metadataDetails,
  paragraphLines,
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
  type Placeholders,
} from "./common.ts";
import type { OfficePackage } from "./package.ts";
import type { Tally } from "./rewrite.ts";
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
  unwrap,
  type XDocument,
  type XElement,
} from "./xml.ts";

/** Parts that hold the document's own text, as WordprocessingML paragraphs. */
const CONTENT = /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments|glossary\/document)\.xml$/;
/** Parts that hold DrawingML text: charts and SmartArt. */
const DRAWING = /^word\/(charts\/chart\d*|diagrams\/(data|drawing)\d*)\.xml$/;
const COMMENT_PARTS = /^word\/(comments|commentsExtended|commentsIds|commentsExtensible)\.xml$/;

function contentParts(pkg: OfficePackage): XDocument[] {
  return pkg.paths(CONTENT).map((path) => pkg.xml(path)!).filter(Boolean);
}

const isPicture = (element: XElement) =>
  (element.name === "w:drawing" && hasDescendant(element, ["a:blip", "pic:pic"])) ||
  (element.name === "w:pict" && hasDescendant(element, ["v:imagedata"]) && !hasDescendant(element, ["v:textbox"]));

/** Inside an `mc:Fallback`, a picture repeats one already counted in its `mc:Choice`. */
const inFallback = (element: XElement) => closest(element, ["mc:Fallback"]) !== null;

function isOff(element: XElement | undefined): boolean {
  const value = element && getAttr(element, "w:val");
  return value === "0" || value === "false" || value === "off";
}

/** Runs formatted as hidden ("vanish"): invisible in Word, plain text to anyone reading the file. */
function hiddenRuns(doc: XDocument): XElement[] {
  return elements(doc, "w:r").filter((run) => {
    const props = children(run, "w:rPr")[0];
    const vanish = props && children(props, "w:vanish")[0];
    return vanish !== undefined && !isOff(vanish);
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
  for (const doc of contentParts(pkg)) {
    for (const element of descendants(doc)) {
      if (isPicture(element) && !inFallback(element)) images += 1;
      else if (REVISIONS.includes(element.name) && !inProperties(element)) revisions += 1;
    }
    hidden += hiddenRuns(doc).length;
  }
  const comments = pkg.xml("word/comments.xml");
  const metadata = metadataDetails(pkg);
  for (const author of authors(pkg)) metadata.push(["author", author]);
  const template = attachedTemplate(pkg);
  if (template) metadata.push(["attachedTemplate", template]);
  const embedded = pkg.paths(/^word\/embeddings\//);
  return [
    ...finding("images", images),
    ...finding("comments", comments ? elements(comments, "w:comment").length : 0),
    ...finding("revisions", revisions),
    ...finding("hiddenText", hidden),
    ...finding(
      "embedded",
      embedded.length,
      embedded.map((path) => ["file", path.slice(path.lastIndexOf("/") + 1)]),
    ),
    ...finding("metadata", metadata.length, metadata),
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
    for (const name of ["w:rsids", "w:docVars", "w:attachedTemplate"]) {
      for (const element of elements(settings, name)) removeNode(element);
    }
    for (const rel of pkg.rels("word/settings.xml")) {
      if (rel.type.endsWith("/attachedTemplate")) removeNode(rel.element);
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

export function processDocx(
  pkg: OfficePackage,
  rules: Rule[],
  options: CleanOptions,
  placeholders: Placeholders,
  tally: Tally,
): void {
  if (options.acceptRevisions) for (const doc of contentParts(pkg)) acceptRevisions(doc);
  if (options.removeComments) {
    for (const path of pkg.paths(COMMENT_PARTS)) pkg.removePart(path);
    for (const doc of contentParts(pkg)) removeCommentAnchors(doc);
  }
  if (options.removeHiddenText) for (const doc of contentParts(pkg)) hiddenRuns(doc).forEach(removeNode);
  if (options.removeImages) for (const doc of contentParts(pkg)) removePictures(doc, placeholders.image);
  if (options.removeEmbedded) {
    for (const doc of contentParts(pkg)) removeObjects(doc, placeholders.object);
    for (const path of pkg.paths(/^word\/embeddings\//)) {
      pkg.dropReferences(pkg.removePart(path), ["c:externalData", "o:OLEObject"]);
    }
  }

  for (const doc of contentParts(pkg)) {
    keepSpaces(rewriteParagraphs(doc, ["w:t", "w:delText"], ["w:p"], rules, tally));
    rewriteParagraphs(doc, ["w:instrText"], ["w:p"], rules, tally);
    rewriteDrawingText(doc, rules, tally);
    rewriteAltText(doc, rules, tally);
    rewriteAttributes(doc, ["w:instr", "w:tooltip"], rules, tally);
    if (!options.removeMetadata) rewriteAttributes(doc, ["w:author", "w:initials"], rules, tally);
  }
  for (const path of pkg.paths(DRAWING)) {
    const doc = pkg.xml(path)!;
    rewriteDrawingText(doc, rules, tally);
    // Chart caches keep a copy of the labels and series names they show.
    for (const value of elements(doc, "c:v")) {
      rewriteEveryText({ children: [value], root: value }, rules, tally);
    }
  }
  for (const path of pkg.paths(/^customXml\/item\d+\.xml$/)) rewriteEveryText(pkg.xml(path)!, rules, tally);
  rewriteExternalTargets(pkg, rules, tally);

  if (options.removeMetadata) {
    removeMetadata(pkg);
    stripPersonalSettings(pkg);
  } else {
    rewriteMetadata(pkg, rules, tally);
    const people = pkg.xml("word/people.xml");
    if (people) rewriteAttributes(people, ["w15:author"], rules, tally);
  }
  if (options.removeImages || options.removeEmbedded) pkg.collectImages();
}

/** The body text, headers and footers aside, for a quick read before download. */
export function docxText(pkg: OfficePackage): string {
  const doc = pkg.xml("word/document.xml");
  if (!doc) return "";
  return paragraphLines(doc, ["w:t"], "w:p").join("\n");
}
