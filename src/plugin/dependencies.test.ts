import assert from "node:assert/strict";
import { test } from "node:test";
import { readProject } from "../index.ts";
import { findExclusiveConsumers, getConsumers, getImports, matchesImport } from "../plugin.ts";
import { createFixture } from "../testing.ts";

await test("resolved import queries distinguish type aliases, runtime bindings and unknown callers", () => {
  using fixture = createFixture({
    files: {
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
      "src/api.ts": "export type T=number; export const send=1;",
      "src/view.ts": 'import {type T as Input, send as post} from "@/api"; post();',
      "src/export.ts": 'export {send as publish} from "./api.js";',
      "src/other.ts": 'import "unresolved";',
      "src/app.test.ts": 'import {send} from "./api.js";',
    },
  });
  const project = readProject({
    root: fixture.root,
    importsOnly: ["**/*.test.ts"],
    scope: ["src/view.ts"],
  });
  const file = "src/api.ts";
  const [edge] = getImports(project, {
    from: "src/view.ts",
    target: file,
    member: "T",
    phase: "type",
  });
  assert.ok(edge);
  assert.equal(matchesImport(edge, { member: "send", phase: "runtime" }), true);
  assert.equal(matchesImport(edge, { member: "post" }), false);
  assert.equal(matchesImport(edge, { member: "T", phase: "runtime" }), false);
  assert.equal(getImports(project, { specifier: "unresolved" }).length, 1);
  assert.deepEqual(getConsumers(project, { file, member: "T", phase: "type" }), [edge]);
  const send = { file, member: "send", phase: "runtime" } as const;
  assert.deepEqual(
    getConsumers(project, send)
      .map((x) => x.file)
      .toSorted(),
    ["src/app.test.ts", "src/export.ts", "src/view.ts"],
  );
  assert.deepEqual(
    getConsumers(project, { ...send, includeImportsOnly: false }),
    getImports(project, { target: file, member: "send" }),
  );
});

await test("selecting a test yields its export witness unless a production consumer might use it", () => {
  const tests = ["a.test.ts", "b.test.ts"];
  const files = {
    "lib.ts": "export const probe=1;",
    "a.test.ts": 'import {probe} from "./lib.js";',
    "b.test.ts": 'import {probe as run} from "./lib.js";',
  };
  function findings(extra: string) {
    using app = createFixture({ files: { ...files, "prod.ts": extra } });
    const project = readProject({ root: app.root, scope: ["b.test.ts"], importsOnly: tests });

    return [...findExclusiveConsumers(project, { from: "lib.ts", by: tests })];
  }
  const [item] = findings("export {};");
  assert.equal(item?.name, "probe");
  assert.deepEqual(
    item?.consumers.map((x) => x.file),
    ["b.test.ts", "a.test.ts"],
  );
  assert.deepEqual(findings('import * as tools from "./lib.js"; forward(tools);'), []);
  assert.deepEqual(findings('export {probe} from "./lib.js";'), []);
});
