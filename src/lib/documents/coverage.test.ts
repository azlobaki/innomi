import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { invertRules, restoreRules } from "../restore.ts";
import type { Rule } from "../types.ts";
import type { CleanOptions } from "./common.ts";
import { DocumentError, NO_CLEANING, inspectDocument, processDocument } from "./index.ts";

// Small packages holding one value in every place Office may store it. Each
// place is tagged, so a failure names the ones that leaked.

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS = [
  `xmlns:w="${WORD}"`,
  `xmlns:r="${RELS}"`,
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
  'xmlns:o="urn:schemas-microsoft-com:office:office"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"',
].join(" ");
const NAME = "Alice Martin";
const PLACEHOLDERS = { image: "[image]", object: "[object]" };
const ALL: CleanOptions = {
  removeImages: true,
  removeMetadata: true,
  removeComments: true,
  acceptRevisions: true,
  removeHiddenText: true,
  removeEmbedded: true,
  flattenFormulas: true,
};

const rule = (find: string, replace: string, options: Partial<Rule> = {}): Rule => ({
  id: find,
  find,
  replace,
  caseSensitive: false,
  wholeWord: false,
  ignoreAccents: false,
  ...options,
});
const RULES = [rule(NAME, "[ANON_1]")];
const at = (place: string) => `${NAME}#${place}`;

type Files = Record<string, string | Uint8Array>;
const zip = (files: Files) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v])));
const rels = (...items: [id: string, type: string, target: string, external?: boolean][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items
    .map(([id, type, target, external]) => `<Relationship Id="${id}" Type="${type.includes("/") ? type : `${RELS}/${type}`}" Target="${target}"${external ? ' TargetMode="External"' : ""}/>`)
    .join("")}</Relationships>`;
const TYPES = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>';

const docx = (body: string, more: Files = {}) =>
  zip({
    "[Content_Types].xml": TYPES,
    "_rels/.rels": rels(["r1", "officeDocument", "word/document.xml"]),
    "word/document.xml": `<w:document ${NS}><w:body>${body}</w:body></w:document>`,
    ...more,
  });
const xlsx = (sheet: string, more: Files = {}, book = '<sheets><sheet name="Feuil1" sheetId="1" r:id="r1"/></sheets>') =>
  zip({
    "[Content_Types].xml": TYPES,
    "_rels/.rels": rels(["r1", "officeDocument", "xl/workbook.xml"]),
    "xl/workbook.xml": `<workbook xmlns="${SHEET}" xmlns:r="${RELS}">${book}</workbook>`,
    "xl/_rels/workbook.xml.rels": rels(["r1", "worksheet", "worksheets/sheet1.xml"], ["r2", "sharedStrings", "sharedStrings.xml"]),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${SHEET}" xmlns:r="${RELS}">${sheet}</worksheet>`,
    ...more,
  });

function run(kind: "docx" | "xlsx", bytes: Uint8Array, rules = RULES, options: CleanOptions = NO_CLEANING, restoring = false) {
  const result = processDocument(kind, bytes, `a.${kind}`, rules, options, PLACEHOLDERS, { restoring });
  const files = unzipSync(result.bytes);
  const text = (path: string) => (files[path] ? strFromU8(files[path]) : "");
  const all = Object.entries(files)
    .map(([path, data]) => `${path}\n${/\.(docx|xlsx)$/.test(path) ? Object.values(unzipSync(data)).map((d) => strFromU8(d)).join("\n") : strFromU8(data)}`)
    .join("\n");
  return { result, files, text, all };
}
const leaked = (all: string) => [...all.matchAll(/Alice(?: |%20)Martin(?:#|%23)?([\w-]*)/g)].map((m) => m[1]);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof DocumentError ? error.code : String(error);
  }
  return "none";
};

const WORD_PLACES = `
<w:p><w:bookmarkStart w:id="0" w:name="${at("bookmark")}"/><w:r><w:t>${at("text")}</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>
<w:p><w:sdt><w:sdtPr><w:alias w:val="${at("alias")}"/><w:tag w:val="${at("tag")}"/><w:dropDownList w:lastValue="${at("last")}"><w:listItem w:displayText="${at("item")}" w:value="${at("value")}"/></w:dropDownList></w:sdtPr><w:sdtContent><w:r><w:t>x</w:t></w:r></w:sdtContent></w:sdt></w:p>
<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="${at("field")}"/><w:helpText w:val="${at("help")}"/><w:statusText w:val="${at("status")}"/><w:textInput><w:default w:val="${at("default")}"/></w:textInput></w:ffData></w:fldChar></w:r></w:p>
<w:p><w:r><w:pict><v:shape alt="${at("vml-alt")}" o:title="${at("vml-title")}"><v:textpath string="${at("watermark")}"/></v:shape></w:pict></w:r></w:p>
<w:p><m:oMath><m:r><m:t>${at("equation")}</m:t></m:r></m:oMath></w:p>
<w:p><w:permStart w:id="1" w:ed="${at("editor")}"/><w:del w:id="2" w:author="x"><w:r><w:delInstrText>HYPERLINK "${at("deleted-field")}"</w:delInstrText></w:r></w:del></w:p>
<w:tbl><w:tblPr><w:tblCaption w:val="${at("caption")}"/><w:tblDescription w:val="${at("description")}"/></w:tblPr></w:tbl>`;
const WORD_PARTS: Files = {
  "word/_rels/document.xml.rels": rels(
    ["r1", "hyperlink", `https://x.test/${encodeURIComponent(at("url"))}`, true],
    ["r2", "comments", "notes/remarks.xml"],
    ["r3", "settings", "settings.xml"],
  ),
  "word/notes/remarks.xml": `<w:comments ${NS}><w:comment w:id="0" w:author="${at("comment-author")}"><w:p><w:r><w:t>${at("comment")}</w:t></w:r></w:p></w:comment></w:comments>`,
  "word/styles.xml": `<w:styles ${NS}><w:style w:type="character" w:styleId="H"><w:name w:val="${at("style")}"/></w:style></w:styles>`,
  "word/settings.xml": `<w:settings ${NS}><w:mailMerge><w:query w:val="${at("mail-merge")}"/></w:mailMerge><w:docVars><w:docVar w:name="n" w:val="${at("variable")}"/></w:docVars></w:settings>`,
  "word/people.xml": `<w15:people ${NS}><w15:person w15:author="${at("person")}"><w15:presenceInfo w15:providerId="AD" w15:userId="${at("user-id")}"/></w15:person></w15:people>`,
  "word/charts/chartEx1.xml": `<cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"><cx:v>${at("chart-ex")}</cx:v></cx:chartSpace>`,
  "word/theme/theme1.xml": `<a:theme ${NS} name="${at("theme")}"/>`,
  "customXml/item1.xml": `<d a="${at("xml-attribute")}">${at("xml-text")}</d>`,
};

test("a rule reaches every place a Word file keeps text in", () => {
  for (const options of [NO_CLEANING, ALL]) {
    const { all, result } = run("docx", docx(WORD_PLACES, WORD_PARTS), RULES, options);
    assert.deepEqual(leaked(all), []);
    assert.deepEqual(result.warnings, []);
  }
});

const SHEET_PLACES = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${at("cell")}</t></is></c></row></sheetData>
<autoFilter ref="A1:A2"><filterColumn colId="0"><filters><filter val="${at("filter")}"/></filters></filterColumn><filterColumn colId="1"><customFilters><customFilter val="${at("custom-filter")}"/></customFilters></filterColumn></autoFilter>
<conditionalFormatting><cfRule type="containsText" text="${at("format")}"><formula>NOT(ISERROR(SEARCH("${at("format-formula")}",A1)))</formula></cfRule></conditionalFormatting>`;
const SHEET_PARTS: Files = {
  "xl/worksheets/_rels/sheet1.xml.rels": rels(["r1", "comments", "../comments/comment1.xml"], ["r2", "table", "../tables/table1.xml"]),
  "xl/comments/comment1.xml": `<comments xmlns="${SHEET}"><authors><author>${at("comment-author")}</author></authors><commentList><comment ref="A1" authorId="0"><text><t>${at("comment")}</t></text></comment></commentList></comments>`,
  "xl/externalLinks/externalLink1.xml": `<externalLink xmlns="${SHEET}"><externalBook><sheetNames><sheetName val="${at("linked-sheet")}"/></sheetNames><sheetDataSet><sheetData sheetId="0"><row r="1"><cell r="A1" t="str"><v>${at("linked-value")}</v></cell></row></sheetData></sheetDataSet></externalBook></externalLink>`,
  "xl/connections.xml": `<connections xmlns="${SHEET}"><connection id="1" name="${at("connection")}"><dbPr connection="User ID=${at("connection-string")}"/></connection></connections>`,
  "xl/slicers/slicer1.xml": `<slicers xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><slicer name="s" caption="${at("slicer")}"/></slicers>`,
  "xl/pivotCache/pivotCacheDefinition1.xml": `<pivotCacheDefinition xmlns="${SHEET}" refreshedBy="${at("refreshed-by")}"><cacheFields><cacheField name="${at("pivot-field")}"><sharedItems><s v="${at("pivot-item")}"/></sharedItems></cacheField></cacheFields></pivotCacheDefinition>`,
  "xl/tables/table1.xml": `<table xmlns="${SHEET}" id="1" name="${at("table")}" displayName="${at("table-display")}" ref="C5:C6"><tableColumns><tableColumn id="1" name="${at("column")}" totalsRowLabel="${at("total")}"><calculatedColumnFormula>"${at("column-formula")}"</calculatedColumnFormula></tableColumn></tableColumns></table>`,
  "customXml/item1.xml": `<d a="${at("xml-attribute")}">${at("xml-text")}</d>`,
};

test("a rule reaches every place an Excel file keeps text in", () => {
  const book = `<sheets><sheet name="Feuil1" sheetId="1" r:id="r1"/></sheets><definedNames><definedName name="${NAME.replace(" ", "_")}" comment="${at("name-comment")}">Feuil1!$A$1</definedName></definedNames>`;
  for (const options of [NO_CLEANING, ALL]) {
    const { all, result } = run("xlsx", xlsx(SHEET_PLACES, SHEET_PARTS, book), RULES, options);
    assert.deepEqual(leaked(all), []);
    assert.deepEqual(result.warnings, []);
  }
});

test("reads files whatever prefix their XML uses", () => {
  const book = zip({
    "[Content_Types].xml": TYPES,
    "xl/workbook.xml": `<x:workbook xmlns:x="${SHEET}" xmlns:rel="${RELS}"><x:sheets><x:sheet name="${NAME}" sheetId="1" rel:id="r1"/></x:sheets></x:workbook>`,
    "xl/_rels/workbook.xml.rels": rels(["r1", "worksheet", "worksheets/sheet1.xml"]),
    "xl/worksheets/sheet1.xml": `<x:worksheet xmlns:x="${SHEET}"><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1"><x:v>612345678</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
    "xl/sharedStrings.xml": `<x:sst xmlns:x="${SHEET}"><x:si><x:t>${NAME}</x:t></x:si></x:sst>`,
  });
  const excel = run("xlsx", book, [...RULES, rule("612345678", "[TEL_1]")]);
  assert.deepEqual(leaked(excel.all), []);
  assert.match(excel.text("xl/worksheets/sheet1.xml"), /<x:c r="B1" t="inlineStr"><x:is><x:t xml:space="preserve">\[TEL_1\]<\/x:t><\/x:is><\/x:c>/);
  assert.match(excel.result.preview, /\[ANON_1\]\t\[TEL_1\]/);

  // Strict Open XML, with the main namespace as the default one.
  const strict = "http://purl.oclc.org/ooxml/wordprocessingml/main";
  const word = run("docx", zip({
    "[Content_Types].xml": TYPES,
    "word/document.xml": `<document xmlns="${strict}"><body><p><r><t>${NAME}</t></r></p></body></document>`,
  }));
  assert.deepEqual(leaked(word.all), []);
  assert.equal(word.result.preview, "[ANON_1]");
});

test("refuses a file whose content it does not recognize", () => {
  const foreign = zip({ "[Content_Types].xml": TYPES, "word/document.xml": `<doc xmlns="urn:other"><t>${NAME}</t></doc>` });
  assert.equal(code(() => inspectDocument("docx", foreign)), "unknown");
  assert.equal(code(() => inspectDocument("xlsx", xlsx("", {}, "<other/>"))), "unknown");
});

test("warns when a value it searched for is still in the file it hands back", () => {
  const found = (more: Files) => run("docx", docx("<w:p/>", more)).result.warnings;
  assert.deepEqual(found({ "word/fontTable.xml": `<w:fonts ${NS}><w:font w:name="${NAME}"/></w:fonts>` }), [
    { id: "leftover", count: 1, details: [[NAME, "word/fontTable.xml"]] },
  ]);
  const utf16 = new Uint8Array([...NAME].flatMap((c) => [c.charCodeAt(0), 0]));
  assert.deepEqual(found({ "word/media/image1.emf": utf16 })[0]?.details, [[NAME, "word/media/image1.emf"]]);
  // Numbers left alone on purpose, and replacements holding the value, are not leaks.
  const quiet = [rule("45", "[N]"), rule("ACME", "ACME-X")];
  const sheet = '<sheetData><row r="1"><c r="A1"><v>45231</v></c><c r="B1" t="inlineStr"><is><t>ACME</t></is></c></row></sheetData>';
  assert.deepEqual(run("xlsx", xlsx(sheet), quiet).result.warnings, []);
});

test("tabs, breaks and special hyphens separate words in Word", () => {
  const word = [rule("Paul", "[P]", { wholeWord: true }), rule("Jean-Luc", "[J]"), rule(NAME, "[A]")];
  const body = `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1"/></w:tabs></w:pPr><w:r><w:t>Paul</w:t><w:tab/><w:t>Directeur</w:t></w:r></w:p>
<w:p><w:r><w:t>Jean</w:t><w:noBreakHyphen/><w:t>Luc, Alice</w:t><w:br/><w:t>Martin.</w:t></w:r></w:p>`;
  const { result, text } = run("docx", docx(body), word);
  assert.equal(result.preview, "[P]\tDirecteur\n[J], [A].");
  assert.ok(!text("word/document.xml").includes("noBreakHyphen"));
  const restored = run("docx", docx("<w:p><w:r><w:t>Nom</w:t><w:tab/><w:t>PERSON_1</w:t></w:r></w:p>"), invertRules([rule("Alice", "PERSON_1")]), NO_CLEANING, true);
  assert.equal(restored.result.preview, "Nom\tAlice");
});

test("links and fields follow a renamed bookmark", () => {
  const body = `<w:p><w:bookmarkStart w:id="0" w:name="Contrat_ACME"/><w:bookmarkEnd w:id="0"/><w:hyperlink w:anchor="Contrat_ACME"><w:r><w:t>x</w:t></w:r></w:hyperlink><w:r><w:instrText> REF Contrat_ACME \\h </w:instrText></w:r></w:p>`;
  const { text } = run("docx", docx(body), [rule("ACME", "[ANON_2]")]);
  const doc = text("word/document.xml");
  const name = /w:name="([^"]+)"/.exec(doc)![1];
  assert.match(name, /^[\p{L}_][\p{L}\p{N}_]*$/u);
  assert.ok(doc.includes(`w:anchor="${name}"`) && doc.includes(` REF ${name} \\h `));
});

test("removes text hidden by a style, and keeps what two styles show again", () => {
  const styles = `<w:styles ${NS}><w:style w:type="character" w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="character" w:styleId="Hid"><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="HidP"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`;
  const body = `<w:p><w:r><w:rPr><w:rStyle w:val="Hid"/></w:rPr><w:t>caché1</w:t></w:r><w:r><w:t>visible1</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="HidP"/></w:pPr><w:r><w:t>caché2</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Hid"/></w:rPr><w:t>visible2</w:t></w:r><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>visible3</w:t></w:r></w:p>`;
  const file = docx(body, { "word/styles.xml": styles });
  assert.equal(inspectDocument("docx", file).find((f) => f.id === "hiddenText")?.count, 2);
  const { all } = run("docx", file, [], { ...NO_CLEANING, removeHiddenText: true });
  assert.ok(!all.includes("caché1") && !all.includes("caché2"));
  assert.ok(["visible1", "visible2", "visible3"].every((text) => all.includes(text)));
});

test("removes the thumbnail and unusual metadata parts", () => {
  const file = docx("<w:p/>", {
    "_rels/.rels": rels(
      ["r1", "officeDocument", "word/document.xml"],
      ["r2", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail", "docProps/thumbnail.jpeg"],
      ["r3", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "package/services/metadata/core-properties/1.psmdcp"],
    ),
    "docProps/thumbnail.jpeg": "MINIATURE",
    "package/services/metadata/core-properties/1.psmdcp": '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Jean Dupont</dc:creator></cp:coreProperties>',
  });
  const findings = inspectDocument("docx", file);
  assert.ok(findings.some((f) => f.id === "thumbnail"));
  assert.deepEqual(findings.find((f) => f.id === "metadata")?.details, [["dc:creator", "Jean Dupont"]]);
  const { all } = run("docx", file, [], { ...NO_CLEANING, removeMetadata: true });
  assert.ok(!all.includes("MINIATURE") && !all.includes("thumbnail") && !all.includes("Jean Dupont"));
});

test("removes pictures from fallbacks, fills and Excel page headers", () => {
  const body = `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wpg"><w:drawing><a:graphic><a:blip r:embed="i1"/></a:graphic></w:drawing></mc:Choice><mc:Fallback><w:pict><v:group><v:shape><v:imagedata r:id="i1"/></v:shape><v:shape><v:textbox/></v:shape></v:group></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>
<w:p><w:r><w:drawing><a:spPr><a:blipFill><a:blip r:embed="i2"/></a:blipFill></a:spPr><w:t/></w:drawing></w:r></w:p>`;
  const word = run("docx", docx(body, {
    "word/_rels/document.xml.rels": rels(["i1", "image", "media/image1.png"], ["i2", "image", "media/image2.png"]),
    "word/media/image1.png": "PNG1",
    "word/media/image2.png": "PNG2",
  }), [], ALL);
  assert.deepEqual(Object.keys(word.files).filter((path) => path.includes("media")), []);
  const excel = xlsx('<sheetData/><legacyDrawingHF r:id="h1"/>', {
    "xl/worksheets/_rels/sheet1.xml.rels": rels(["h1", "vmlDrawing", "../drawings/vmlDrawing1.vml"]),
    "xl/drawings/vmlDrawing1.vml": `<xml ${NS}><v:shape><v:imagedata o:relid="i1" o:title="logo"/></v:shape></xml>`,
    "xl/drawings/_rels/vmlDrawing1.vml.rels": rels(["i1", "image", "../media/image1.png"]),
    "xl/media/image1.png": "PNG",
  });
  assert.equal(inspectDocument("xlsx", excel).find((f) => f.id === "images")?.count, 1);
  const { files, text } = run("xlsx", excel, [], ALL);
  assert.equal(files["xl/media/image1.png"], undefined);
  assert.ok(!text("xl/worksheets/sheet1.xml").includes("legacyDrawingHF"));
});

test("says so when a picture could not be removed", () => {
  const file = xlsx("<sheetData/>", {
    "xl/richData/_rels/richValueRel.xml.rels": rels(["i1", "image", "../media/image1.png"]),
    "xl/richData/richValueRel.xml": `<richValueRels xmlns="urn:x" xmlns:r="${RELS}"><rel r:id="i1"/></richValueRels>`,
    "xl/media/image1.png": "PNG",
  });
  assert.deepEqual(run("xlsx", file, [], ALL).result.warnings, [{ id: "imagesLeft", count: 1, details: [["file", "image1.png"]] }]);
});

test("applies the rules inside embedded Office files, and names the others", () => {
  const inner = xlsx(`<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${NAME}</t></is></c></row></sheetData>`);
  const file = docx("<w:p/>", { "word/embeddings/classeur.xlsx": inner, "word/embeddings/oleObject1.bin": "contenu opaque" });
  const { all, result } = run("docx", file);
  assert.deepEqual(leaked(all), []);
  assert.equal(result.total, 1);
  assert.deepEqual(result.warnings, [{ id: "embeddedKept", count: 1, details: [["file", "oleObject1.bin"]] }]);
});

test("removes embedded files from Excel", () => {
  const file = xlsx('<sheetData/><oleObjects><oleObject progId="Word.Document" shapeId="1" r:id="o1"/></oleObjects>', {
    "xl/worksheets/_rels/sheet1.xml.rels": rels(["o1", "package", "../embeddings/lettre.docx"]),
    "xl/embeddings/lettre.docx": docx(`<w:p><w:r><w:t>${NAME}</w:t></w:r></w:p>`),
  });
  const { files, text } = run("xlsx", file, RULES, ALL);
  assert.equal(files["xl/embeddings/lettre.docx"], undefined);
  assert.ok(!text("xl/worksheets/sheet1.xml").includes("oleObject"));
});

test("replaces a number a formula or a pivot table kept a copy of", () => {
  const phone = [rule("612345678", "[TEL_1]")];
  const sheet = '<sheetData><row r="1"><c r="A1"><v>612345678</v></c><c r="B1"><f>A1</f><v>612345678</v></c><c r="C1"><f>A1+1</f><v>612345679</v></c></row></sheetData>';
  const pivot = {
    "xl/pivotCache/pivotCacheDefinition1.xml": `<pivotCacheDefinition xmlns="${SHEET}"><cacheFields><cacheField name="t"><sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1"><n v="612345678"/><n v="5"/></sharedItems></cacheField></cacheFields></pivotCacheDefinition>`,
    "xl/pivotCache/pivotCacheRecords1.xml": `<pivotCacheRecords xmlns="${SHEET}"><r><n v="612345678"/></r></pivotCacheRecords>`,
  };
  for (const options of [NO_CLEANING, ALL]) {
    const { all, text } = run("xlsx", xlsx(sheet, pivot), phone, options);
    assert.ok(!all.includes("612345678"));
    assert.ok(all.includes("612345679") && text("xl/pivotCache/pivotCacheDefinition1.xml").includes('<n v="5"/>'));
  }
});

test("a short number never cuts into a chart's figures", () => {
  const chart = '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:cat><c:strCache><c:pt idx="0"><c:v>Lot 45</c:v></c:pt></c:strCache></c:cat><c:val><c:numCache><c:pt idx="0"><c:v>45231</c:v></c:pt><c:pt idx="1"><c:v>45</c:v></c:pt></c:numCache></c:val></c:chartSpace>';
  const { text } = run("docx", docx("<w:p/>", { "word/charts/chart1.xml": chart }), [rule("45", "[N]")]);
  const out = text("word/charts/chart1.xml");
  assert.ok(out.includes("<c:v>Lot [N]</c:v>") && out.includes("<c:v>45231</c:v>"));
  assert.ok(!out.includes("<c:v>45</c:v>") && !out.includes('idx="1"'));
});

test("keeps table columns distinct, and formulas in step with them", () => {
  const sheet = `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ACME</t></is></c><c r="B1" t="inlineStr"><is><t>Bob</t></is></c></row><row r="2"><c r="C2"><f>SUM(Ventes_ACME[ACME],Ventes_ACME[[#This Row],[Bob]],Ventes_ACME[@Bob],TauxACME)</f><v>1</v></c></row></sheetData>`;
  const file = xlsx(sheet, {
    "xl/worksheets/_rels/sheet1.xml.rels": rels(["t1", "table", "../tables/table1.xml"]),
    "xl/tables/table1.xml": `<table xmlns="${SHEET}" id="1" name="Ventes_ACME" displayName="Ventes_ACME" ref="A1:B2"><tableColumns count="2"><tableColumn id="1" name="ACME"/><tableColumn id="2" name="Bob"/></tableColumns></table>`,
  }, '<sheets><sheet name="F" sheetId="1" r:id="r1"/></sheets><definedNames><definedName name="TauxACME">F!$A$1</definedName></definedNames>');
  const { text } = run("xlsx", file, [rule("ACME", "[P1]"), rule("Bob", "[P1]")]);
  const table = text("xl/tables/table1.xml");
  const columns = [...table.matchAll(/<tableColumn [^>]*name="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(new Set(columns).size, 2);
  const displayName = /displayName="([^"]*)"/.exec(table)![1];
  const defined = /definedName name="([^"]*)"/.exec(text("xl/workbook.xml"))![1];
  const escape = (name: string) => name.replace(/[[\]]/g, "'$&");
  const cells = text("xl/worksheets/sheet1.xml");
  assert.ok(cells.includes(`SUM(${displayName}[${escape(columns[0])}],${displayName}[[#This Row],[${escape(columns[1])}]],${displayName}[@${escape(columns[1])}],${defined})`), cells);
  assert.deepEqual([...cells.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]), columns);
  assert.doesNotMatch(displayName + defined, /ACME|[[\]]/);
});

for (const marker of ["ANON_2", "Client"]) test(`restores a sheet named after the marker [${marker}], without its brackets`, () => {
  const rules = [rule("ACME", `[${marker}]`)];
  const file = xlsx('<sheetData><row r="1"><c r="A1"><f>ACME!B1</f><v>1</v></c></row></sheetData>', {}, '<sheets><sheet name="ACME" sheetId="1" r:id="r1"/></sheets>');
  const hidden = run("xlsx", file, rules);
  assert.ok(hidden.text("xl/workbook.xml").includes(`name="${marker}"`));
  const back = run("xlsx", hidden.result.bytes, restoreRules(rules), NO_CLEANING, true);
  assert.ok(back.text("xl/workbook.xml").includes('name="ACME"'));
  assert.ok(back.text("xl/worksheets/sheet1.xml").includes("'ACME'!B1"));
});

test("reports the spellings it met, so a restore can use them", () => {
  const { result } = run("docx", docx("<w:p><w:r><w:t>Alice Martin</w:t></w:r></w:p>"), [rule("alice martin", "[ANON_1]")]);
  assert.deepEqual(result.forms, { "alice martin": "Alice Martin" });
});

test("refuses a file that unpacks to an unreasonable size", () => {
  // Enough bytes for the size declared below to be a possible one.
  const bomb = docx("<w:p/>", { "word/media/zero.bin": new Uint8Array(randomBytes(400_000)) });
  // The size a zip declares for a part sits 24 bytes into its directory entry.
  const view = new DataView(bomb.buffer, bomb.byteOffset, bomb.byteLength);
  for (let i = 0; i < bomb.length - 46; i++) {
    if (view.getUint32(i, true) === 0x02014b50 && strFromU8(bomb.subarray(i + 46, i + 65)) === "word/media/zero.bin") {
      view.setUint32(i + 24, 310 * 1024 * 1024, true);
    }
  }
  assert.equal(code(() => inspectDocument("docx", bomb)), "unpacked");
});

test("formulas follow the sheets of a linked workbook, and ranges of sheets", () => {
  const book = '<sheets><sheet name="ACME" sheetId="1" r:id="r1"/><sheet name="Fin" sheetId="2" r:id="r1"/></sheets><externalReferences><externalReference r:id="x1"/></externalReferences>';
  const file = xlsx(`<sheetData><row r="1"><c r="A1"><f>[1]ACME!A1+'[1]ACME sud'!A1+SUM(ACME:Fin!B2)</f><v>1</v></c></row></sheetData>`, {
    "xl/_rels/workbook.xml.rels": rels(["r1", "worksheet", "worksheets/sheet1.xml"], ["x1", "externalLink", "externalLinks/externalLink1.xml"]),
    "xl/externalLinks/externalLink1.xml": `<externalLink xmlns="${SHEET}"><externalBook><sheetNames><sheetName val="ACME"/><sheetName val="ACME sud"/></sheetNames></externalBook></externalLink>`,
  }, book);
  const { text } = run("xlsx", file, [rule("ACME", "[C]")]);
  assert.ok(text("xl/externalLinks/externalLink1.xml").includes('<sheetName val="C"/><sheetName val="C sud"/>'));
  assert.ok(text("xl/worksheets/sheet1.xml").includes("<f>'[1]C'!A1+'[1]C sud'!A1+SUM('C:Fin'!B2)</f>"), text("xl/worksheets/sheet1.xml"));
});

test("finds a name an identifier writes with underscores", () => {
  const { text } = run("xlsx", xlsx("<sheetData/>", {}, '<sheets><sheet name="F" sheetId="1" r:id="r1"/></sheets><definedNames><definedName name="Salaire_Alice_Martin">F!$A$1</definedName></definedNames>'));
  assert.ok(text("xl/workbook.xml").includes('name="Salaire_ANON_1"'));
});

test("rewrites the words of a number format, and leaves its codes alone", () => {
  const styles = `<styleSheet xmlns="${SHEET}"><numFmts><numFmt numFmtId="164" formatCode="0 &quot;ACME&quot;"/></numFmts></styleSheet>`;
  const { text } = run("xlsx", xlsx("<sheetData/>", { "xl/styles.xml": styles }), [rule("ACME", "[C]"), rule("0", "zero")]);
  assert.ok(text("xl/styles.xml").includes('formatCode="0 &quot;[C]&quot;"'));
});

test("a column name with a line break stays equal to its header", () => {
  const file = xlsx(`<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Alice\nMartin</t></is></c></row></sheetData>`, {
    "xl/worksheets/_rels/sheet1.xml.rels": rels(["t1", "table", "../tables/table1.xml"]),
    "xl/tables/table1.xml": `<table xmlns="${SHEET}" id="1" name="T" displayName="T" ref="A1:A2"><tableColumns count="1"><tableColumn id="1" name="Alice_x000a_Martin"/></tableColumns></table>`,
  });
  const { text } = run("xlsx", file);
  assert.ok(text("xl/tables/table1.xml").includes('name="[ANON_1]"'));
  assert.match(text("xl/worksheets/sheet1.xml"), /<t[^>]*>\[ANON_1\]<\/t>/);
});

test("the names of a format are not taken for people", () => {
  const { result } = run("docx", docx('<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>', {
    "word/theme/theme1.xml": `<a:theme ${NS} name="Office"><a:prstClr val="black"/></a:theme>`,
  }), [rule("Center", "[X]"), rule("Black", "[Y]"), rule("Microsoft", "[Z]"), rule("45", "[N]")]);
  assert.deepEqual(result.warnings, []);
});

test("a cell outside Excel's grid does not blow up the preview", () => {
  const { result } = run("xlsx", xlsx('<sheetData><row r="1"><c r="ZZZZZ1"><v>7</v></c></row></sheetData>'));
  assert.equal(result.preview, "## Feuil1\n7\n");
});
