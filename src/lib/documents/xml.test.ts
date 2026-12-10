import assert from "node:assert/strict";
import { test } from "node:test";
import { elements, getAttr, parseXml, serializeXml, setAttr, setText, XmlError } from "./xml.ts";

const SAMPLE =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n' +
  '<w:document xmlns:w="urn:w" a=\'1 &gt; 0\'><!-- note --><w:p><w:t xml:space="preserve"> A &amp; B &#233; </w:t><w:br/></w:p>' +
  "<x><![CDATA[<raw>]]></x><empty></empty></w:document>";

test("writes back exactly what it read when nothing changed", () => {
  assert.equal(serializeXml(parseXml(SAMPLE)), SAMPLE);
});

test("decodes entities and character references", () => {
  const doc = parseXml(SAMPLE);
  const [t] = elements(doc, "w:t");
  assert.equal(t.children[0].kind === "text" && t.children[0].value, " A & B é ");
  assert.equal(getAttr(doc.root, "a"), "1 > 0");
});

test("escapes only what changed", () => {
  const doc = parseXml(SAMPLE);
  setText(elements(doc, "w:t")[0], "<X & Y>");
  setAttr(doc.root, "a", 'say "hi"');
  const out = serializeXml(doc);
  assert.ok(out.includes("<w:t xml:space=\"preserve\">&lt;X &amp; Y&gt;</w:t>"));
  assert.ok(out.includes('a="say &quot;hi&quot;"'));
  assert.ok(out.includes("<!-- note -->"));
  assert.ok(out.includes("<![CDATA[<raw>]]>"));
});

test("refuses entity declarations and broken markup", () => {
  assert.throws(() => parseXml('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>'), XmlError);
  assert.throws(() => parseXml("<a><b></a>"), XmlError);
  assert.throws(() => parseXml("<a>"), XmlError);
});

test("keeps a > inside a quoted attribute value", () => {
  const doc = parseXml('<a f="x>1"><b/></a>');
  assert.equal(getAttr(doc.root, "f"), "x>1");
  assert.equal(elements(doc, "b").length, 1);
});
