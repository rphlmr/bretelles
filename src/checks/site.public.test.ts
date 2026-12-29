import assert from "node:assert/strict";
import { test } from "node:test";
import { defineRules, noImports } from "../plugin.ts";
import { visitFixture } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

await test("Runtime selections retain original names, type-only members, and opaque namespace uses", () => {
  using app = createFixture({
    files: {
      "src/host.ts": "export const run=1; export type Port=boolean;",
      "src/page.ts": [
        'import { type Port, run as start } from "./host.js";',
        'export type { Port as Ref } from "./host.js";',
        'import * as host from "./host.js"; use(host);',
        'import {run as other} from "external";',
      ].join("\n"),
    },
  });
  const rules = defineRules({
    host: {
      guideline: "Use the public API.",
      create: noImports((site) => {
        const { edge } = site;
        assert.equal(site.imports(edge.specifier), true);
        assert.equal(site.imports("src/host.ts"), edge.specifier === "./host.js");
        assert.equal(site.importsRuntime("src/host.ts", "start"), edge.line === 3);

        return [
          site.resolved,
          site.importsRuntime(["src/host.ts", "external"], ["start", "run"]),
          site.importsRuntime("src/host.ts", "Port"),
        ].join(" ");
      }),
    },
  });
  const findings = visitFixture(rules, { root: app.root });
  assert.deepEqual(
    findings.map((f) => f.message),
    [
      "src/host.ts true false",
      "src/host.ts false false",
      "src/host.ts true true",
      "external true false",
    ],
  );
  const selected = visitFixture(rules, { root: app.root, scope: ["src/host.ts"] });
  assert.deepEqual(selected, findings.slice(0, 3));
});
