import assert from "node:assert/strict";
import { test } from "node:test";
import { anonymize } from "./anonymize.ts";
import { suggest } from "./suggest.ts";
import type { Rule } from "./types.ts";

const rule = (find: string): Rule => ({
  id: find, find, replace: "[X]", caseSensitive: false, wholeWord: false, ignoreAccents: false,
});
const plain = (text: string) => [{ text, ruleId: null }];
const values = (text: string, rules: Rule[] = []) =>
  suggest(anonymize(text, rules).sourcePieces, rules).map(({ kind, value }) => `${kind} ${value}`);

test("points at e-mails, phone numbers, IBANs and IP addresses", () => {
  assert.deepEqual(
    values("Écrire à lea.roy@exemple.fr ou au 06 12 34 56 78 (+33 6 98 76 54 32), depuis 192.168.1.24. IBAN FR14 2004 1010 0505 0001 3M02 606."),
    ["email lea.roy@exemple.fr", "phone 06 12 34 56 78", "phone +33 6 98 76 54 32", "ip 192.168.1.24", "iban FR14 2004 1010 0505 0001 3M02 606"],
  );
});

test("leaves alone what only looks like one", () => {
  // A wrong checksum, a version, a date, an amount, an order number.
  assert.deepEqual(values("FR14 2004 1010 0505 0001 3M02 607, v1.2.3.400, 12/03/2024, 2024-03-12, 1 250 000,00 €, n° 20240312001"), []);
  assert.deepEqual(values("[EMAIL_1] [TEL_2] [ANON_3]"), []);
});

test("points at the first or last name left behind by a rule on the full name", () => {
  const text = "Mme Martin a répondu. Alice est d’accord. La martinière et la place Alice-Guy.";
  assert.deepEqual(values(text, [rule("Alice Martin")]), ["name Martin", "name Alice"]);
  // Particles and short words are no one's name; a part another rule covers is not left behind.
  assert.deepEqual(values("de la part de Roy", [rule("Jean de la Roy")]), ["name Roy"]);
  assert.deepEqual(values("Martin", [rule("Alice Martin"), rule("Martin")]), []);
  assert.deepEqual(values("contrat de vente", [rule("contrat de vente annuel")]), []);
});

test("shows a value in full when a rule only covers part of it", () => {
  assert.deepEqual(values("alice.martin@x.fr et alice", [rule("alice")]), ["email alice.martin@x.fr"]);
  assert.deepEqual(values("alice@x.fr", [rule("alice@x.fr")]), []);
  // In a document only the result is known: a value with a marker in it is not the original one.
  assert.deepEqual(suggest(plain("[X]@x.fr, bob@x.fr"), [rule("alice")]), [{ kind: "email", value: "bob@x.fr", count: 1 }]);
  assert.deepEqual(suggest(plain("PERSON_1@x.fr"), [{ ...rule("alice"), replace: "PERSON_1" }]), []);
});

test("counts each value once, whatever its spelling, and caps the list", () => {
  assert.deepEqual(suggest(plain("a@b.fr A@B.fr a@b.fr"), []), [{ kind: "email", value: "a@b.fr", count: 3 }]);
  const many = Array.from({ length: 80 }, (_, i) => `user${i}@b.fr`).join(" ");
  assert.equal(suggest(plain(many), []).length, 50);
});

test("stays fast on a long text with no break", () => {
  const started = performance.now();
  for (const text of ["1".repeat(200_000), "a".repeat(200_000), "a.".repeat(100_000), "+1 ".repeat(60_000)]) suggest(plain(text), []);
  assert.ok(performance.now() - started < 1500, `${performance.now() - started} ms`);
});
