import assert from "node:assert/strict";
import { test } from "node:test";
import { defineRules, missingImports } from "../plugin.ts";
import { visitFixture } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

await test("A registry import covers one module, even with multiple matching edges, and must have the requested phase", () => {
  const registry = "src/main.ts";
  const first = "src/widgets/a.ts";
  const second = "src/widgets/b.ts";
  const factory = 'import {widget} from "kit";';
  using app = createFixture({
    files: {
      [first]: `${factory}\nimport {widget as another} from "kit"; export const a=widget();`,
      [second]: `${factory} export const b=widget();`,
      [registry]: 'import type { a } from "./widgets/a.js"; import "./widgets/b.js";',
    },
  });
  const rules = defineRules({
    list: {
      guideline: "Import each widget at runtime from the registry.",
      create: missingImports(
        {
          from: registry,
          phase: "runtime",
          matching: { under: "src/widgets", specifier: "kit", member: "widget", phase: "runtime" },
        },
        () => "Register this module.",
      ),
    },
  });

  for (const focus of [registry, first, second]) {
    const findings = visitFixture(rules, { root: app.root, scope: [focus] });
    assert.deepEqual(
      findings.map((f) => f.at.file),
      focus === second ? [] : [first],
    );
  }

  const edits = { [registry]: 'import "./widgets/a.js"; import "./widgets/b.js";' };
  assert.deepEqual(visitFixture(rules, { root: app.root, edits }), []);
  assert.deepEqual(visitFixture(rules, { root: app.root, files: [first] }), []);
  assert.throws(
    () => missingImports({ from: "../index.ts", matching: {} }, () => "Missing"),
    /project-relative/,
  );
});
