// Small but realistic Office files, built from XML strings, for the unit tests
// and the browser test. Each hides the kind of thing a real file carries
// without anyone noticing: an author, a comment, a tracked deletion, hidden
// text, a picture, a name split across runs, a hidden sheet, a sheet named
// after a client, formulas pointing at it.
import { strToU8, zipSync } from "fflate";

const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const core = (creator) =>
  `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>${creator}</dc:creator><cp:lastModifiedBy>${creator}</cp:lastModifiedBy><dc:title>Dossier Alice Martin</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">2026-01-02T03:04:05Z</dcterms:created></cp:coreProperties>`;
const app = `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Office Word</Application><Company>ACME Lyon</Company></Properties>`;

const files = (entries) => zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v])));

export function makeDocx() {
  const run = (text, props = "") => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const picture = `<w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="Photo" descr="Portrait d'Alice Martin"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="photo.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const document = `${XML}<w:document ${W}><w:body>
<w:p>${run("Contrat de ")}${run("Al", "<w:b/>")}${run("ice Mar", "<w:i/>")}${run("tin, joignable à alice@acme.com.")}</w:p>
<w:p><w:commentRangeStart w:id="0"/>${run("Client : ACME.")}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>
<w:p><w:del w:id="1" w:author="Jean Dupont" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>Ancien salaire : 42 000 €</w:delText></w:r></w:del><w:ins w:id="2" w:author="Jean Dupont" w:date="2026-01-01T00:00:00Z">${run("Salaire confidentiel.")}</w:ins></w:p>
<w:p>${run("Note interne invisible", "<w:vanish/>")}${run("Fin.")}</w:p>
<w:p>${picture}</w:p>
<w:p><w:hyperlink r:id="rIdLink" w:tooltip="Écrire à alice@acme.com">${run("Écrire")}</w:hyperlink></w:p>
<w:sectPr/></w:body></w:document>`;
  const comments = `${XML}<w:comments ${W}><w:comment w:id="0" w:author="Jean Dupont" w:initials="JD"><w:p>${run("Vérifier avec Alice Martin")}</w:p></w:comment></w:comments>`;
  return files({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`,
    "word/document.xml": document,
    "word/_rels/document.xml.rels": `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rIdImg" Type="${REL}/image" Target="media/image1.png"/><Relationship Id="rIdCom" Type="${REL}/comments" Target="comments.xml"/><Relationship Id="rIdLink" Type="${REL}/hyperlink" Target="mailto:alice@acme.com" TargetMode="External"/></Relationships>`,
    "word/comments.xml": comments,
    "word/media/image1.png": PNG,
    "docProps/core.xml": core("Jean Dupont"),
    "docProps/app.xml": app,
  });
}

export function makeXlsx() {
  const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return files({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/><Override PartName="/xl/comments1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook ${S} xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x15ac="http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac"><mc:AlternateContent><mc:Choice Requires="x15"><x15ac:absPath url="C:\\Users\\jdupont\\Documents\\"/></mc:Choice></mc:AlternateContent><sheets><sheet name="Synthèse" sheetId="1" r:id="rId1"/><sheet name="ACME" sheetId="2" state="hidden" r:id="rId2"/></sheets><definedNames><definedName name="Total">ACME!$B$2</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId4" Type="${REL}/calcChain" Target="calcChain.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `${XML}<sst ${S} count="4" uniqueCount="4"><si><t>Client</t></si><si><r><t>Alice </t></r><r><rPr><b/></rPr><t>Martin</t></r></si><si><t>ACME</t></si><si><t>Montant</t></si></sst>`,
    "xl/worksheets/sheet1.xml": `${XML}<worksheet ${S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>3</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><f>ACME!B2*2</f><v>84</v></c><c r="C2" t="str"><f>"Contact: "&amp;"alice@acme.com"</f><v>Contact: alice@acme.com</v></c></row><row r="3" hidden="1"><c r="A3"><v>612345678</v></c><c r="B3"><v>45231</v></c></row></sheetData><legacyDrawing r:id="rIdVml"/></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rIdCom" Type="${REL}/comments" Target="../comments1.xml"/><Relationship Id="rIdVml" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/></Relationships>`,
    "xl/worksheets/sheet2.xml": `${XML}<worksheet ${S}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Alice Martin</t></is></c></row><row r="2"><c r="B2"><v>42</v></c></row></sheetData></worksheet>`,
    "xl/calcChain.xml": `${XML}<calcChain ${S}><c r="B2" i="1"/><c r="C2" i="1"/></calcChain>`,
    "xl/comments1.xml": `${XML}<comments ${S}><authors><author>Jean Dupont</author></authors><commentList><comment ref="A2" authorId="0"><text><r><t>Appeler Alice Martin</t></r></text></comment></commentList></comments>`,
    "xl/drawings/vmlDrawing1.vml": `<xml xmlns:v="urn:schemas-microsoft-com:vml"><v:shape id="c1"/></xml>`,
    "docProps/core.xml": core("Jean Dupont"),
  });
}
