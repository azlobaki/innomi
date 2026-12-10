import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
// Shared with the browser test.
import { makeDocx, makeXlsx } from "../../../scripts/fixtures.mjs";
import type { Rule } from "../types.ts";
import { DocumentError, NO_CLEANING, detectKind, inspectDocument, outputName, processDocument } from "./index.ts";
import { cleanSheetName, rewriteFormula } from "./xlsx.ts";
import { newTally, rewriteFragments } from "./rewrite.ts";
import { decodeText, detectSeparator, encodeText } from "./plain.ts";
import { invertRules } from "../restore.ts";

let seq = 0;
const rule = (find: string, replace: string, options: Partial<Rule> = {}): Rule => ({
  id: `r${++seq}`,
  find,
  replace,
  caseSensitive: false,
  wholeWord: false,
  ignoreAccents: false,
  ...options,
});

const RULES = [
  rule("Alice Martin", "[ANON_1]"),
  rule("alice@acme.com", "[EMAIL_1]"),
  rule("ACME", "[ANON_2]"),
  rule("612345678", "[TEL_1]"),
];
const PLACEHOLDERS = { image: "[image]", object: "[object]" };
const ALL = {
  removeImages: true,
  removeMetadata: true,
  removeComments: true,
  acceptRevisions: true,
  removeHiddenText: true,
  removeEmbedded: true,
  flattenFormulas: true,
};

function unzipText(bytes: Uint8Array): Record<string, string> {
  return Object.fromEntries(
    Object.entries(unzipSync(bytes)).map(([name, data]) => [name, /\.(xml|rels|vml)$/.test(name) ? strFromU8(data) : `<${data.length} bytes>`]),
  );
}

const everything = (files: Record<string, string>) => Object.values(files).join("\n");

test("rewrites a match split over several fragments", () => {
  const tally = newTally(RULES);
  const out = rewriteFragments(["Contrat de ", "Al", "ice Mar", "tin, ok"], RULES, tally);
  assert.deepEqual(out, ["Contrat de ", "[ANON_1]", "", ", ok"]);
  assert.equal(tally.total, 1);
  assert.equal(rewriteFragments(["rien", " ici"], RULES, newTally(RULES)), null);
});

test("keeps untouched text in the fragment it came from", () => {
  const out = rewriteFragments(["a ACME b", " c ", "ACME"], RULES, newTally(RULES));
  assert.deepEqual(out, ["a [ANON_2] b", " c ", "[ANON_2]"]);
});

test("detects file kinds and refuses legacy or unknown formats", () => {
  const zip = makeDocx();
  assert.equal(detectKind("a.docx", zip), "docx");
  assert.equal(detectKind("a.CSV", new Uint8Array([97])), "csv");
  assert.equal(detectKind("notes.md", new Uint8Array([97])), "text");
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      return error instanceof DocumentError ? error.code : "other";
    }
    return "none";
  };
  assert.equal(code(() => detectKind("a.doc", new Uint8Array([1]))), "legacy");
  assert.equal(code(() => detectKind("a.xlsx", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))), "legacy");
  assert.equal(code(() => detectKind("a.docx", new Uint8Array([1, 2]))), "corrupt");
  assert.equal(code(() => detectKind("a.pdf", new Uint8Array([1]))), "unsupported");
  assert.equal(code(() => processDocument("docx", new Uint8Array([0x50, 0x4b, 1]), "a.docx", RULES, NO_CLEANING, PLACEHOLDERS)), "corrupt");
});

test("reports what a Word file hides", () => {
  const findings = Object.fromEntries(inspectDocument("docx", makeDocx()).map((f) => [f.id, f]));
  assert.equal(findings.images.count, 1);
  assert.equal(findings.comments.count, 1);
  assert.equal(findings.revisions.count, 2);
  assert.equal(findings.hiddenText.count, 1);
  const metadata = findings.metadata.details!.map(([key, value]) => `${key}=${value}`);
  assert.ok(metadata.includes("dc:creator=Jean Dupont"));
  assert.ok(metadata.includes("Company=ACME Lyon"));
  assert.ok(metadata.includes("author=Jean Dupont"));
});

test("anonymizes a Word file and keeps its formatting runs", () => {
  const result = processDocument("docx", makeDocx(), "Contrat Alice Martin.docx", RULES, NO_CLEANING, PLACEHOLDERS);
  const files = unzipText(result.bytes);
  const doc = files["word/document.xml"];
  assert.ok(!everything(files).includes("Alice Martin"), "a name survived somewhere");
  assert.ok(!everything(files).includes("alice@acme.com"));
  assert.ok(doc.includes('<w:t xml:space="preserve">[ANON_1]</w:t>'));
  assert.ok(doc.includes("<w:b/>"), "the bold run went away");
  assert.ok(files["word/_rels/document.xml.rels"].includes('Target="mailto:[EMAIL_1]"'));
  assert.ok(doc.includes('w:tooltip="Écrire à [EMAIL_1]"'));
  assert.ok(doc.includes("Portrait d&apos;[ANON_1]") || doc.includes("Portrait d'[ANON_1]"));
  assert.ok(files["word/comments.xml"].includes("Vérifier avec [ANON_1]"));
  assert.ok(files["docProps/core.xml"].includes("Dossier [ANON_1]"));
  // Nothing removed without being asked.
  assert.ok(files["word/media/image1.png"]);
  assert.ok(doc.includes("<w:delText>"));
  assert.equal(result.fileName, "Contrat [ANON_1].innomi.docx");
  assert.equal(result.counts[RULES[0].id], 4);
  assert.match(result.preview, /Contrat de \[ANON_1\], joignable à \[EMAIL_1\]\./);
});

test("cleans a Word file of comments, revisions, hidden text, pictures and metadata", () => {
  const result = processDocument("docx", makeDocx(), "a.docx", RULES, ALL, PLACEHOLDERS);
  const files = unzipText(result.bytes);
  const doc = files["word/document.xml"];
  const all = everything(files);
  assert.equal(files["word/comments.xml"], undefined);
  assert.equal(files["word/media/image1.png"], undefined);
  assert.ok(!doc.includes("commentRangeStart") && !doc.includes("commentReference"));
  assert.ok(!files["word/_rels/document.xml.rels"].includes("comments.xml"));
  assert.ok(!files["word/_rels/document.xml.rels"].includes("image1.png"));
  assert.ok(!files["[Content_Types].xml"].includes("comments.xml"));
  assert.ok(!all.includes("42 000"), "a tracked deletion survived");
  assert.ok(doc.includes("Salaire confidentiel."), "an accepted insertion went away");
  assert.ok(!doc.includes("<w:ins"));
  assert.ok(!all.includes("invisible"), "hidden text survived");
  assert.ok(doc.includes("Fin."));
  assert.ok(doc.includes(">[image]</w:t>"));
  assert.ok(!all.includes("Jean Dupont"), "an author survived");
  assert.ok(!all.includes("ACME Lyon") && !all.includes("[ANON_2] Lyon"), "the company survived");
  assert.ok(files["docProps/core.xml"].includes("<cp:coreProperties"));
  // Still a well-formed package the next run can open.
  assert.ok(inspectDocument("docx", result.bytes).every((f) => f.id !== "comments" && f.id !== "images"));
});

test("reports what an Excel file hides", () => {
  const findings = Object.fromEntries(inspectDocument("xlsx", makeXlsx()).map((f) => [f.id, f]));
  assert.deepEqual(findings.hiddenSheets.details, [["hidden", "ACME"]]);
  assert.equal(findings.hiddenRows.count, 1);
  assert.equal(findings.formulas.count, 2);
  assert.equal(findings.comments.count, 1);
  const metadata = findings.metadata.details!.map(([key, value]) => `${key}=${value}`);
  assert.ok(metadata.includes("absPath=C:\\Users\\jdupont\\Documents\\"));
  assert.ok(metadata.includes("author=Jean Dupont"));
});

test("anonymizes an Excel file, its sheet names and the formulas that use them", () => {
  const result = processDocument("xlsx", makeXlsx(), "a.xlsx", RULES, NO_CLEANING, PLACEHOLDERS);
  const files = unzipText(result.bytes);
  const all = everything(files);
  assert.ok(!all.includes("Alice"), "a name survived");
  assert.ok(files["xl/sharedStrings.xml"].includes("<t>[ANON_1]</t>"));
  // "[" and "]" are not allowed in a sheet name.
  assert.ok(files["xl/workbook.xml"].includes('name="ANON_2"'));
  assert.ok(files["xl/workbook.xml"].includes("<definedName name=\"Total\">'ANON_2'!$B$2</definedName>"));
  const sheet = files["xl/worksheets/sheet1.xml"];
  assert.ok(sheet.includes("<f>'ANON_2'!B2*2</f>"));
  assert.ok(sheet.includes("&quot;[EMAIL_1]&quot;") || sheet.includes('"[EMAIL_1]"'));
  assert.ok(sheet.includes("<v>Contact: [EMAIL_1]</v>"));
  // A phone stored as a number becomes text; a date serial is left alone.
  assert.ok(sheet.includes('<c r="A3" t="inlineStr"><is><t xml:space="preserve">[TEL_1]</t></is></c>'));
  assert.ok(sheet.includes('<c r="B3"><v>45231</v></c>'));
  assert.ok(files["xl/comments1.xml"].includes("Appeler [ANON_1]"));
  assert.ok(files["xl/calcChain.xml"]);
  assert.match(result.preview, /## Synthèse\nClient\tMontant\n\[ANON_1\]\t84\tContact: \[EMAIL_1\]/);
});

test("cleans an Excel file of formulas, comments and metadata", () => {
  const result = processDocument("xlsx", makeXlsx(), "a.xlsx", RULES, ALL, PLACEHOLDERS);
  const files = unzipText(result.bytes);
  const all = everything(files);
  const sheet = files["xl/worksheets/sheet1.xml"];
  assert.ok(!sheet.includes("<f>"), "a formula survived");
  assert.ok(sheet.includes('<c r="B2"><v>84</v></c>'));
  assert.ok(sheet.includes('<c r="C2" t="inlineStr"><is><t xml:space="preserve">Contact: [EMAIL_1]</t></is></c>'));
  assert.equal(files["xl/calcChain.xml"], undefined);
  assert.ok(!files["[Content_Types].xml"].includes("calcChain"));
  assert.equal(files["xl/comments1.xml"], undefined);
  assert.equal(files["xl/drawings/vmlDrawing1.vml"], undefined);
  assert.ok(!sheet.includes("legacyDrawing"));
  assert.ok(!all.includes("jdupont") && !all.includes("Jean Dupont"));
  assert.ok(!files["xl/workbook.xml"].includes("mc:AlternateContent"));
});

test("restores the markers of a processed document", () => {
  const anonymized = processDocument("docx", makeDocx(), "a.docx", RULES, NO_CLEANING, PLACEHOLDERS);
  const restored = processDocument("docx", anonymized.bytes, anonymized.fileName, invertRules(RULES), NO_CLEANING, PLACEHOLDERS);
  const doc = unzipText(restored.bytes)["word/document.xml"];
  assert.ok(doc.includes("Alice Martin"));
  assert.ok(!doc.includes("[ANON_1]"));
  assert.equal(restored.fileName, "a.innomi.docx");
});

test("rewrites sheet references and literals, never cell references", () => {
  const renames = new Map([["ACME", "Client A"], ["Mon onglet", "X"]]);
  const tally = newTally(RULES);
  assert.equal(rewriteFormula("ACME!A1+'Mon onglet'!B2", renames, null, tally), "'Client A'!A1+'X'!B2");
  assert.equal(rewriteFormula('IF(A1="ACME";"ok ""ACME""";ACME1)', new Map(), RULES, tally), 'IF(A1="[ANON_2]";"ok ""[ANON_2]""";ACME1)');
  assert.equal(rewriteFormula("SUM(ACMEX!A1)", renames, null, tally), "SUM(ACMEX!A1)");
  assert.equal(cleanSheetName("[ANON_1]: a/b?"), "ANON_1 ab");
  assert.equal(cleanSheetName("x".repeat(40)).length, 31);
});

test("keeps a text file's encoding", () => {
  const latin = new Uint8Array([0x48, 0xe9, 0x6c, 0xe8, 0x6e, 0x65]); // "Hélène" in Windows-1252
  const decoded = decodeText(latin);
  assert.deepEqual(decoded, { text: "Hélène", encoding: "windows-1252" });
  assert.deepEqual([...encodeText("Hélène", "windows-1252").bytes], [...latin]);
  // A character the encoding lacks: the file moves to UTF-8 with a BOM.
  const moved = encodeText("Hélène → [X]", "windows-1252");
  assert.equal(moved.encoding, "utf-8-bom");
  assert.equal(decodeText(moved.bytes).text, "Hélène → [X]");
  const bom = encodeText("é", "utf-8-bom").bytes;
  assert.deepEqual([...bom], [0xef, 0xbb, 0xbf, 0xc3, 0xa9]);
  assert.equal(decodeText(encodeText("é", "utf-16le").bytes).text, "é");
});

test("anonymizes a CSV and warns about markers that break its columns", () => {
  const csv = new TextEncoder().encode("nom;email\nAlice Martin;alice@acme.com\n");
  const rules = [rule("Alice Martin", "Martin; Alice"), rule("alice@acme.com", "[EMAIL_1]")];
  const result = processDocument("csv", csv, "clients.csv", rules, NO_CLEANING, PLACEHOLDERS);
  assert.equal(new TextDecoder().decode(result.bytes), "nom;email\nMartin; Alice;[EMAIL_1]\n");
  assert.deepEqual(result.warnings, [{ id: "separator", count: 1, details: [["marker", "Martin; Alice"]] }]);
  assert.equal(detectSeparator("a,b,c\n1;2"), ",");
  assert.equal(detectSeparator("a\tb\n"), "\t");
});

test("passes the file name through the rules and keeps it safe", () => {
  assert.equal(outputName("Dossier ACME.csv", RULES), "Dossier [ANON_2].innomi.csv");
  assert.equal(outputName("ACME", [rule("ACME", "a/b")]), "ab.innomi");
  assert.equal(outputName("ACME.txt", [rule("ACME", "")]), "document.innomi.txt");
});
