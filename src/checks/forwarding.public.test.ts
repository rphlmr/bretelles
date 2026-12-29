import assert from "node:assert/strict";
import { test } from "node:test";

import { defineRules, noForwarding } from "../plugin.ts";
import { visitFixture } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

await test("Allowing local type aliases never permits explicit forwards or a renamed value", () => {
  using fixture = createFixture({
    files: {
      "internal.ts": "export const item=1; export type T=number;",
      "other.ts": 'export * from "./internal.js";',
      "index.api.ts": [
        'import {item as raw, type T} from "./internal.js";',
        "export const wrapped = () => raw;",
        "export const alias = raw;",
        "export type Alias = T;",
        'export type {T} from "./internal.js";',
        'export * from "./internal.js";',
        "function mine() {} export { mine };",
      ].join("\n"),
    },
  });
  const rules = defineRules({
    strict: {
      guideline: "Define the binding in the entry or import it directly.",
      create: noForwarding({ from: "*.api.ts" }),
    },
    values: {
      guideline: "Define the binding in the entry or import it directly.",
      create: noForwarding({ from: "*.api.ts", allowTypeAliases: true, requireInline: true }),
    },
  });
  const findings = visitFixture(rules, { root: fixture.root });
  assert.deepEqual(
    findings.map(({ rule, at }) => [rule, at.line]),
    [
      ...[3, 4, 5, 6].map((line) => ["strict", line]),
      ...[3, 5, 6, 7].map((line) => ["values", line]),
    ],
  );
  assert.throws(() => noForwarding({ from: [] }));
});
