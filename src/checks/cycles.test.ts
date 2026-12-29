import assert from "node:assert/strict";
import { test } from "node:test";
import { defineRules, noCycles } from "../plugin.ts";
import { visitFixture } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

await test("Grouping reveals a cycle across four files, including one type edge, without a file cycle", () => {
  using app = createFixture({
    files: {
      "src/a/main.ts": 'import "../b/public.js";',
      "src/a/public.ts": "export type Public = string;",
      "src/b/main.ts": 'import type {Public} from "../a/public.js";',
      "src/b/public.ts": "export {};",
      "src/c/public.ts": "export {};",
    },
  });
  const rules = defineRules({
    files: {
      guideline: "Extract shared dependencies to break the cycle.",
      create: noCycles({ includeTypes: true }),
    },
    values: {
      guideline: "Extract shared dependencies to break the cycle.",
      create: noCycles({ groupBy: "src/*", includeTypes: false }),
    },
    owners: {
      guideline: "Extract shared dependencies to break the cycle.",
      create: noCycles({ groupBy: "src/*", includeTypes: true }),
    },
  });
  const findings = visitFixture(rules, { root: app.root });
  assert.deepEqual(
    findings.map((f) => f.rule),
    ["owners"],
  );
  assert.match(findings[0]?.message ?? "", /src\/a.*src\/b.*src\/a/);
  assert.deepEqual(visitFixture(rules, { root: app.root, scope: ["src/c"] }), []);
});
