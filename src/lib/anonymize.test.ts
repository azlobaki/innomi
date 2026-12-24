import assert from "node:assert/strict";
import { test } from "node:test";
// Explicit extensions: `node --test` runs this file directly, with no bundler
// to resolve them.
import { anonymize } from "./anonymize.ts";
import type { Rule } from "./types.ts";

let seq = 0;
const rule = (
  find: string,
  replace = "",
  caseSensitive = false,
  options: Partial<Rule> = {},
): Rule => ({
  id: `r${++seq}`,
  find,
  replace,
  caseSensitive,
  wholeWord: false,
  ignoreAccents: false,
  ...options,
});

test("replaces matches and deletes when the replacement is empty", () => {
  const name = rule("Alice", "PERSONNE_1");
  const marking = rule("CONFIDENTIEL", "");
  const result = anonymize("CONFIDENTIEL: Alice a appelé Alice.", [name, marking]);
  assert.equal(result.output, ": PERSONNE_1 a appelé PERSONNE_1.");
  assert.equal(result.counts[name.id], 2);
  assert.equal(result.counts[marking.id], 1);
  assert.equal(result.total, 3);
});

test("does not cascade one rule's output into the next rule", () => {
  const result = anonymize("Alice et Bob", [
    rule("Alice", "Bob"),
    rule("Bob", "Carol"),
  ]);
  assert.equal(result.output, "Bob et Carol");
});

test("never re-scans text it just wrote", () => {
  const result = anonymize("secret", [rule("secret", "secret-secret")]);
  assert.equal(result.output, "secret-secret");
});

test("ignores case by default", () => {
  const result = anonymize("ACME acme AcMe", [rule("acme", "X")]);
  assert.equal(result.output, "X X X");
  assert.equal(result.total, 3);
});

test("honours case-sensitive rules", () => {
  const result = anonymize("ACME acme", [rule("acme", "X", true)]);
  assert.equal(result.output, "ACME X");
  assert.equal(result.total, 1);
});

test("mixes case-sensitive and case-insensitive rules in one pass", () => {
  const exact = rule("IP", "<PROTO>", true);
  const loose = rule("serveur", "<HOST>");
  const result = anonymize("Le Serveur IP et le serveur ip", [exact, loose]);
  assert.equal(result.output, "Le <HOST> <PROTO> et le <HOST> ip");
  assert.equal(result.counts[exact.id], 1);
  assert.equal(result.counts[loose.id], 2);
});

test("prefers the longest match at a given position", () => {
  const result = anonymize("Jean Dupont et Jean", [
    rule("Jean", "P2"),
    rule("Jean Dupont", "P1"),
  ]);
  assert.equal(result.output, "P1 et P2");
});

test("resolves overlapping occurrences like replaceAll", () => {
  const pair = rule("aa", "-");
  const result = anonymize("aaaa", [pair]);
  assert.equal(result.output, "aaaa".replaceAll("aa", "-"));
  assert.equal(result.counts[pair.id], 2);
});

test("keeps indexes aligned on characters that grow when lowercased", () => {
  const result = anonymize("Café CAFÉ İstanbul", [
    rule("café", "<C>"),
    rule("İstanbul", "<V>"),
  ]);
  assert.equal(result.output, "<C> <C> <V>");
});

test("is inert on empty text, empty needles and empty rule lists", () => {
  assert.equal(anonymize("texte", [rule("", "X")]).output, "texte");
  assert.equal(anonymize("", [rule("a", "X")]).output, "");
  assert.equal(anonymize("texte", []).output, "texte");
});

test("reports zero for rules that never match", () => {
  const miss = rule("introuvable", "X");
  const result = anonymize("bonjour", [miss]);
  assert.equal(result.counts[miss.id], 0);
  assert.equal(result.total, 0);
});

test("cuts the source and the output at the same places", () => {
  const name = rule("Alice", "P1");
  const result = anonymize("Bonjour Alice, ici Alice.", [name]);
  assert.equal(result.sourcePieces.map((piece) => piece.text).join(""), "Bonjour Alice, ici Alice.");
  assert.equal(result.outputPieces.map((piece) => piece.text).join(""), result.output);
  assert.deepEqual(
    result.sourcePieces.map((piece) => [piece.text, piece.ruleId]),
    [
      ["Bonjour ", null],
      ["Alice", name.id],
      [", ici ", null],
      ["Alice", name.id],
      [".", null],
    ],
  );
});

test("marks a deletion as an empty output piece the UI can point at", () => {
  const dropped = rule("CONFIDENTIEL ", "");
  const result = anonymize("CONFIDENTIEL rapport", [dropped]);
  assert.deepEqual(result.outputPieces, [
    { text: "", ruleId: dropped.id },
    { text: "rapport", ruleId: null },
  ]);
  assert.equal(result.sourcePieces[0].text, "CONFIDENTIEL ");
});

test("returns one untouched piece when nothing matches", () => {
  const result = anonymize("bonjour", [rule("absent", "X")]);
  assert.deepEqual(result.sourcePieces, [{ text: "bonjour", ruleId: null }]);
  assert.deepEqual(result.outputPieces, [{ text: "bonjour", ruleId: null }]);
  assert.deepEqual(anonymize("", []).sourcePieces, []);
});

test("handles a large paste in reasonable time", () => {
  const text = "nom: Alice, ip: 10.0.0.1\n".repeat(20_000);
  const started = performance.now();
  const result = anonymize(text, [rule("Alice", "P1"), rule("10.0.0.1", "IP1")]);
  const elapsed = performance.now() - started;
  assert.equal(result.total, 40_000);
  assert.ok(elapsed < 2000, `too slow: ${elapsed.toFixed(0)} ms`);
});

test("whole-word rules leave longer words alone", () => {
  const paul = rule("Paul", "P1", false, { wholeWord: true });
  const result = anonymize("Paul, Paulette et paul_2 voient PAUL.", [paul]);
  assert.equal(result.output, "P1, Paulette et paul_2 voient P1.");
  assert.equal(result.counts[paul.id], 2);
});

test("whole-word rules only check the sides that are letters", () => {
  const domain = rule("@acme.com", "@x.test", false, { wholeWord: true });
  const result = anonymize("alice@acme.com et bob@acme.community", [domain]);
  assert.equal(result.output, "alice@x.test et bob@acme.community");
});

test("whole-word boundaries understand accented letters", () => {
  const result = anonymize("Rene René Renée", [rule("Ren", "X", false, { wholeWord: true })]);
  assert.equal(result.output, "Rene René Renée");
  const exact = anonymize("René et Renée", [rule("René", "X", false, { wholeWord: true })]);
  assert.equal(exact.output, "X et Renée");
});

test("accent-insensitive rules find every spelling", () => {
  const helene = rule("Hélène", "P1", false, { ignoreAccents: true });
  const result = anonymize("Hélène, Helene, HELENE, HÉLÈNE", [helene]);
  assert.equal(result.output, "P1, P1, P1, P1");
  const strict = anonymize("Hélène, Helene", [rule("Hélène", "P1")]);
  assert.equal(strict.output, "P1, Helene");
});

test("accent folding keeps offsets on characters it cannot fold", () => {
  const result = anonymize("œuvre de Zoë, İstanbul, Zoe", [
    rule("zoe", "Z", false, { ignoreAccents: true }),
  ]);
  assert.equal(result.output, "œuvre de Z, İstanbul, Z");
});

test("accent-insensitive and case-sensitive together", () => {
  const result = anonymize("Élise ELISE élise", [
    rule("Elise", "E", true, { ignoreAccents: true }),
  ]);
  assert.equal(result.output, "E ELISE élise");
});

test("finds a name whatever spaces, breaks or invisible characters it is typed with", () => {
  const name = rule("Alice Martin", "P1");
  for (const written of [
    "Alice\u00a0Martin",
    "Alice\u202fMartin",
    "Alice  Martin",
    "Alice\nMartin",
    "Alice \r\nMartin",
    "Alice Mar\u00adtin",
    "Al\u200bice Martin",
  ]) {
    const result = anonymize(`<${written}>`, [name]);
    assert.equal(result.output, "<P1>", JSON.stringify(written));
    assert.equal(result.sourcePieces.map((piece) => piece.text).join(""), `<${written}>`);
  }
  // The other way round: a value copied with a non-breaking space.
  assert.equal(anonymize("Alice Martin", [rule("Alice\u00a0Martin", "P1")]).output, "P1");
});

test("a blank line or a tab still separates two words", () => {
  const name = rule("Alice Martin", "P1");
  assert.equal(anonymize("Alice\n\nMartin", [name]).total, 0);
  assert.equal(anonymize("Alice\tMartin", [name]).total, 0);
});

test("line breaks can be kept as boundaries, for tables", () => {
  const name = rule("Alice Martin", "P1");
  assert.equal(anonymize("x,Alice\nMartin,y", [name], { acrossLines: false }).total, 0);
  assert.equal(anonymize("x,Alice\u00a0Martin,y", [name], { acrossLines: false }).total, 1);
});

test("spaces typed in a rule never swallow a line break at its edge", () => {
  assert.equal(anonymize("M. \nSuite", [rule("M. ", "X")]).total, 0);
  assert.equal(anonymize("a  b c", [rule("  ", "_")]).output, "a_b c");
});

test("composed and decomposed accents are the same letter", () => {
  const decomposed = "He\u0301le\u0300ne";
  assert.equal(anonymize(`${decomposed}!`, [rule("Hélène", "P1")]).output, "P1!");
  assert.equal(anonymize("Hélène!", [rule(decomposed, "P1")]).output, "P1!");
  assert.equal(anonymize(`${decomposed}!`, [rule("helene", "P1", false, { ignoreAccents: true })]).output, "P1!");
  // Never half a letter.
  assert.equal(anonymize(decomposed, [rule("Helene", "P1")]).total, 0);
});

test("typographic apostrophes and hyphens match the typed ones", () => {
  assert.equal(anonymize("Jeanne d\u2019Arc", [rule("d'Arc", "X")]).output, "Jeanne X");
  assert.equal(anonymize("Jean\u2011Pierre", [rule("Jean-Pierre", "X")]).output, "X");
});

test("an invisible character does not make a word boundary", () => {
  const paul = rule("Paul", "P1", false, { wholeWord: true });
  assert.equal(anonymize("Paul\u00adette", [paul]).total, 0);
});

test("many rules on many short values stay fast", () => {
  const rules = Array.from({ length: 100 }, (_, i) => rule(`Nom${i}`, `[A${i}]`, false, { ignoreAccents: i % 2 === 0 }));
  const started = performance.now();
  for (let i = 0; i < 30_000; i++) anonymize(`Paragraphe ${i} pour Dupont à Lyon, avec un peu de texte.`, rules);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 2500, `too slow: ${elapsed.toFixed(0)} ms`);
});
