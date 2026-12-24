import assert from "node:assert/strict";
import { test } from "node:test";
import { anonymize } from "./anonymize.ts";
import { currentForms, dominantForms, invertRules, markerKind, nextMarker, restoreRules, ruleIssues, unknownMarkers } from "./restore.ts";
import type { Rule } from "./types.ts";

let seq = 0;
const rule = (find: string, replace = "", options: Partial<Rule> = {}): Rule => ({
  id: `r${++seq}`,
  find,
  replace,
  caseSensitive: false,
  wholeWord: false,
  ignoreAccents: false,
  ...options,
});

test("restores what was anonymized", () => {
  const rules = [rule("Alice Martin", "[ANON_1]"), rule("alice@acme.com", "[EMAIL_1]")];
  const source = "Écrire à Alice Martin (alice@acme.com).";
  const anonymized = anonymize(source, rules).output;
  assert.equal(anonymized, "Écrire à [ANON_1] ([EMAIL_1]).");
  const reply = "Bonjour [ANON_1], votre adresse [EMAIL_1] est confirmée. [ANON_1]";
  const restored = anonymize(reply, invertRules(rules));
  assert.equal(
    restored.output,
    "Bonjour Alice Martin, votre adresse alice@acme.com est confirmée. Alice Martin",
  );
  assert.equal(restored.counts[rules[0].id], 2);
  assert.equal(restored.counts[rules[1].id], 1);
});

test("markers are matched exactly and as whole words", () => {
  const rules = [rule("Alice", "P1"), rule("Bob", "P10")];
  const restored = anonymize("P1, P10, p1, P1a", invertRules(rules));
  assert.equal(restored.output, "Alice, Bob, p1, P1a");
});

test("deletions are left out of a restore", () => {
  const inverted = invertRules([rule("CONFIDENTIEL", "")]);
  assert.equal(inverted[0].find, "");
  assert.equal(anonymize("rien à restaurer", inverted).total, 0);
});

test("rules without a find stay inert when inverted", () => {
  const inverted = invertRules([rule("", "[X]")]);
  assert.equal(anonymize("[X]", inverted).output, "[X]");
});

test("a restore brings back the spelling actually met", () => {
  const name = rule("alice", "[ANON_1]");
  const result = anonymize("Alice et Alice, puis ALICE", [name]);
  const forms = dominantForms(result.sourcePieces);
  assert.equal(forms[name.id], "Alice");
  assert.equal(anonymize("[ANON_1]", invertRules([name], forms)).output, "Alice");
  assert.equal(anonymize("[ANON_1]", invertRules([name])).output, "alice");
});

test("flags deletions, shared markers, shadowed rules and markers already in the text", () => {
  const a = rule("Alice", "[P]");
  const b = rule("Bob", "[P]");
  const c = rule("CONFIDENTIEL", "");
  const d = rule("alice", "[Q]");
  const e = rule("Carol", "[ANON_1]");
  const issues = ruleIssues([a, b, c, d, e], "Alice parle de [ANON_1].");
  assert.deepEqual(issues[a.id], [{ kind: "sharedMarker", with: 2 }]);
  assert.deepEqual(issues[b.id], [{ kind: "sharedMarker", with: 1 }]);
  assert.deepEqual(issues[c.id], [{ kind: "deletion" }]);
  assert.deepEqual(issues[d.id], [{ kind: "shadowed", by: 1 }]);
  assert.deepEqual(issues[e.id], [{ kind: "markerInSource", count: 1 }]);
});

test("a stricter earlier rule does not shadow a looser one", () => {
  const strict = rule("Alice", "[A]", { caseSensitive: true });
  const loose = rule("alice", "[B]");
  const word = rule("Paul", "[C]", { wholeWord: true });
  const anywhere = rule("Paul", "[D]");
  const issues = ruleIssues([strict, loose, word, anywhere]);
  assert.equal(issues[loose.id], undefined);
  assert.equal(issues[anywhere.id], undefined);
});

test("an accent-insensitive rule shadows the accented spelling", () => {
  const loose = rule("Helene", "[A]", { ignoreAccents: true });
  const accented = rule("Hélène", "[B]");
  assert.deepEqual(ruleIssues([loose, accented])[accented.id], [{ kind: "shadowed", by: 1 }]);
});

test("guesses what a value looks like", () => {
  assert.equal(markerKind("alice@acme.com"), "EMAIL");
  assert.equal(markerKind("https://acme.com/x"), "URL");
  assert.equal(markerKind("10.0.0.1"), "IP");
  assert.equal(markerKind("fe80::1"), "IP");
  assert.equal(markerKind("+33 6 12 34 56 78"), "TEL");
  assert.equal(markerKind("4471"), "NUM");
  assert.equal(markerKind("Alice Martin"), "ANON");
});

test("numbers markers after the highest one already used", () => {
  const a = rule("Alice", "[ANON_1]");
  const b = rule("Bob", "[ANON_4]");
  const c = rule("bob@x.fr", "[EMAIL_1]");
  const fresh = rule("Carol");
  assert.equal(nextMarker([a, b, c, fresh], fresh), "[ANON_5]");
  assert.equal(nextMarker([a, b, c, fresh], rule("carol@x.fr")), "[EMAIL_2]");
  // A rule's own marker does not count against it.
  assert.equal(nextMarker([a], a), "[ANON_1]");
});

test("recognizes markers an AI rewrote on its way back", () => {
  const rules = [rule("Alice", "[ANON_1]"), rule("Bob", "[ANON_12]"), rule("a@x.fr", "[EMAIL_1]")];
  const inverted = restoreRules(rules);
  for (const [written, want] of [
    ["[ANON_1]", "Alice"],
    ["**[ANON_1]**", "**Alice**"],
    ["\\[ANON\\_1\\]", "Alice"],
    ["[ANON\\_1]", "Alice"],
    ["\\[ANON_1\\]", "Alice"],
    ["[anon_1]", "Alice"],
    ["[ANON 1]", "Alice"],
    ["[ANON-1]", "Alice"],
    ["[ ANON_1 ]", "Alice"],
    ["ANON_1 et ANON_12", "Alice et Bob"],
    ["[Email_1]", "a@x.fr"],
    ["ANON_123", "ANON_123"],
  ]) {
    assert.equal(anonymize(written, inverted).output, want, written);
  }
});

test("rewritten forms never steal another rule's marker", () => {
  const rules = [rule("Alice", "[ANON_1]"), rule("Bob", "ANON_1"), rule("Carol", "p1"), rule("Dan", "P1")];
  assert.equal(anonymize("[ANON_1] ANON_1 p1 P1", restoreRules(rules)).output, "Alice Bob Carol Dan");
  // An ordinary word used as a replacement keeps matching exactly.
  assert.equal(anonymize("client Client", restoreRules([rule("ACME", "Client")])).output, "client ACME");
});

test("lists what still looks like a marker after a restore", () => {
  const rules = [rule("Alice [REF_1]", "[ANON_1]")];
  const result = anonymize("[ANON_1], [ANON_7], \\[EMAIL\\_2\\], [ANON_7], [1], [voir note]", restoreRules(rules));
  assert.deepEqual(unknownMarkers(result.outputPieces), ["[ANON_7]", "[EMAIL_2]"]);
});

test("a remembered spelling is dropped once the rule looks for something else", () => {
  const name = rule("alice", "[ANON_1]");
  const seen = dominantForms(anonymize("Alice est là", [name]).sourcePieces);
  const remembered = { [name.id]: { find: "alice", form: seen[name.id] } };
  assert.deepEqual(currentForms([name], remembered), { [name.id]: "Alice" });
  assert.deepEqual(currentForms([{ ...name, find: "Bob" }], remembered), {});
});

test("a remembered spelling never carries a line break or an invisible character", () => {
  const name = rule("alice martin", "[ANON_1]");
  const forms = dominantForms(anonymize("Alice\nMar\u00adtin", [name]).sourcePieces);
  assert.equal(forms[name.id], "Alice Martin");
});

test("rules sharing a marker restore the first value, however it is written", () => {
  const rules = [rule("Alice", "[ANON_1]"), rule("Bob", "[ANON_1]")];
  assert.equal(anonymize("[ANON_1] \\[ANON\\_1\\]", restoreRules(rules)).output, "Alice Alice");
});
