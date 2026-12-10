import assert from "node:assert/strict";
import { test } from "node:test";
import { anonymize } from "./anonymize.ts";
import { dominantForms, invertRules, markerKind, nextMarker, ruleIssues } from "./restore.ts";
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
