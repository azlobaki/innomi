import assert from "node:assert/strict";
import { test } from "node:test";
import type { Rule } from "../types.ts";
import { NO_CLEANING, processDocument } from "./index.ts";

const rule = (find: string, replace: string): Rule => ({
  id: find, find, replace, caseSensitive: false, wholeWord: false, ignoreAccents: false,
});
const RULES = [rule("Hélène", "[ANON_1]"), rule('Dupont & "Fils"', "[ANON_2]"), rule("ACME", 'A "B" <C>')];

function run(name: string, content: string | Uint8Array, rules = RULES) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const kind = /\.(csv|tsv)$/.test(name) ? "csv" : "text";
  const result = processDocument(kind, bytes, name, rules, NO_CLEANING, { image: "", object: "" });
  return { ...result, text: new TextDecoder().decode(result.bytes) };
}

test("finds names behind JSON escapes and writes valid JSON back", () => {
  const { text } = run("a.json", '{"n":"H\\u00e9l\\u00e8ne\\t1","f":"Dupont & \\"Fils\\"","c":"ACME"}');
  assert.deepEqual(JSON.parse(text), { n: "[ANON_1]\t1", f: "[ANON_2]", c: 'A "B" <C>' });
  assert.ok(text.includes("\\t1"), "what no rule matched must keep its escapes");
});

test("finds names behind HTML entities and escapes what it writes", () => {
  const { text } = run("a.html", "<p>H&eacute;l&#232;ne, Dupont &amp; &quot;Fils&quot;, ACME &lt;</p>");
  assert.equal(text, "<p>[ANON_1], [ANON_2], A &quot;B&quot; &lt;C&gt; &lt;</p>");
});

test("finds names in a quoted-printable e-mail, and flags base64 parts", () => {
  const mail = "Content-Transfer-Encoding: quoted-printable\r\n\r\nBonjour H=C3=A9l=\r\n=C3=A8ne =3D\r\n";
  assert.ok(run("a.eml", mail).text.includes("Bonjour [ANON_1] =3D"));
  const warnings = run("b.eml", "Content-Transfer-Encoding: base64\r\n\r\nSMOpbMOobmU=\r\n").warnings;
  assert.deepEqual(warnings, [{ id: "encodedParts", count: 1 }]);
});

test("reads quoted-printable written one byte a character", () => {
  const mail = "Content-Transfer-Encoding: quoted-printable\r\n\r\nBonjour H=E9l=E8ne\r\n";
  assert.ok(run("a.eml", mail).text.includes("Bonjour [ANON_1]\r\n"));
});

test("reads UTF-16 without a byte-order mark, and writes it back the same way", () => {
  const utf16 = new Uint8Array([..."Hélène va bien"].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]));
  const { bytes } = run("a.txt", utf16);
  assert.equal(new TextDecoder("utf-16le").decode(bytes), "[ANON_1] va bien");
  assert.equal(bytes[0], "[".charCodeAt(0));
});

test("a stray byte does not hide the names of a UTF-8 file", () => {
  const encode = (text: string) => [...new TextEncoder().encode(text)];
  const { bytes, warnings } = run("a.log", new Uint8Array([...encode("Hélène "), 0xff, ...encode(" été")]));
  assert.deepEqual([...bytes], [...encode("[ANON_1] "), 0xff, ...encode(" été")]);
  assert.deepEqual(warnings, [{ id: "encoding", count: 1 }]);
});

test("a name written in an encoded form no rule could replace is flagged", () => {
  const { warnings } = run("a.log", "GET /H%C3%A9l%C3%A8ne et <b>Hél</b>ène");
  assert.deepEqual(warnings, [{ id: "leftover", count: 1, details: [["Hélène", "a.log"]] }]);
  assert.deepEqual(run("a.txt", "Hélène").warnings, []);
});

test("a name never spans two rows of a table", () => {
  assert.equal(run("a.csv", "x;Alice\nMartin;y\n", [rule("Alice Martin", "P")]).text, "x;Alice\nMartin;y\n");
});
