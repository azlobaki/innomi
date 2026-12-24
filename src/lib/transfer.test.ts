import assert from "node:assert/strict";
import { test } from "node:test";
import { exportTemplates, importTemplates } from "./transfer.ts";
import type { Template } from "./types.ts";

const template = (name: string, find = "Alice"): Template => ({
  id: `t-${name}`,
  name,
  updatedAt: 5,
  rules: [{ id: "r1", find, replace: "[ANON_1]", caseSensitive: true, wholeWord: false, ignoreAccents: true }],
});

test("templates survive an export and an import, under new ids", () => {
  const source = [template("RH"), template("Juridique", "Bob")];
  const added = importTemplates([], exportTemplates(source))!;
  assert.deepEqual(added.map((t) => t.name), ["RH", "Juridique"]);
  assert.deepEqual(
    added.map((t) => t.rules.map((r) => ({ ...r, id: "" }))),
    source.map((t) => t.rules.map((r) => ({ ...r, id: "" }))),
  );
  const ids = added.flatMap((t) => [t.id, ...t.rules.map((r) => r.id)]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(!ids.includes("r1") && !ids.includes("t-RH"));
});

test("an imported name never replaces a template of the same name", () => {
  const file = exportTemplates([template("RH"), template("rh")]);
  assert.deepEqual(importTemplates([template("RH"), template("RH (2)")], file)!.map((t) => t.name), ["RH (3)", "rh (4)"]);
});

test("refuses what is not a list of templates", () => {
  for (const file of ["", "nope", "{}", "[]", '{"templates":[{"name":""}]}', "null"]) {
    assert.equal(importTemplates([], file), null, file);
  }
  // A bare list, as found in the browser's storage, is fine.
  assert.equal(importTemplates([], JSON.stringify([template("RH")]))!.length, 1);
});
