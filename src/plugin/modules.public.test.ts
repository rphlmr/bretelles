import assert from "node:assert/strict";
import { test } from "node:test";
import { readProject } from "../index.ts";
import { createFixture } from "../testing.ts";
import {
  crossesBoundary,
  getConsumers,
  getExports,
  getReferences,
  readModule,
  resolveImport,
  type PluginModule,
} from "../plugin.ts";

await test("boundaries require two different known groups, in either direction", () => {
  const groups = ["client/**", "server/src/**"];
  const from = "client/ui/card.tsx";
  const to = "server/src/users/api.ts";
  assert.ok(crossesBoundary({ from, to }, groups));
  assert.ok(crossesBoundary({ from: to, to: from }, groups));

  for (const target of [
    from,
    "client/a.ts",
    "client2/a.ts",
    "server/tools/a.ts",
    "contracts/api.ts",
  ]) {
    assert.equal(crossesBoundary({ from, to: target }, groups), false, target);
  }

  assert.equal(crossesBoundary({ from, to }, ["**", "client/**"]), false);
  assert.equal(crossesBoundary({ from, to }, ["client/**", "**"]), true);
});

await test("resolution uses the import mode, skips guessed paths and indexes a module only once", () => {
  const from = "app.ts";
  let reads = 0;
  const edge = {
    file: from,
    line: 1,
    column: 1,
    specifier: "pkg",
    namedOnly: true,
    phase: "runtime",
    resolution: "package_export",
    selections: [],
  } as const;
  const module: PluginModule = {
    file: from,
    declarations: new Set(),
    chains: [],
    forwards: [],
    values: [],
    get dependencies() {
      reads++;
      return [
        { ...edge, kind: "import", target: "app.mts" },
        { ...edge, kind: "require", target: "app.cts" },
        {
          ...edge,
          kind: "import",
          specifier: "pkg/private",
          target: "private.ts",
          resolution: "undeclared",
        },
      ] as const;
    },
  };
  const files = new Set([from, "app.mts", "app.cts"]);
  const project = { modules: new Map([[from, module]]), files, selected: files };
  assert.equal(readModule(project, from), module);
  assert.equal(readModule(project, "unknown"), undefined);
  const request = { from, specifier: "pkg" };
  assert.equal(resolveImport(project, request), "app.mts");
  assert.equal(resolveImport(project, { ...request, kind: "require" }), "app.cts");
  assert.equal(resolveImport(project, { ...request, kind: "type" }), undefined);
  assert.equal(resolveImport(project, { from, specifier: "pkg/private" }), undefined);
  const file = "private.ts";
  const indexed = {
    ...project,
    sources: new Map([[file, { file, workspace: "pkg", analyzed: false }]]),
  };
  assert.equal(resolveImport(indexed, { from, specifier: "pkg/private" }), file);
  assert.equal(resolveImport(project, { from, specifier: "pkg/private" }), undefined);
  assert.equal(reads, 1);
  assert.equal(getConsumers(indexed, { file })[0]?.resolution, "undeclared");
  assert.deepEqual(getConsumers(project, { file }), []);
});

await test("export and reference queries preserve binding identity and do not execute user modules", () => {
  const factory = { file: "api.ts", name: "declare" };
  const slots = { file: "main.ts", name: "items" };
  const source = 'import { declare as make } from "../api.js"; export const same = make();';
  const imports = 'import {same as a} from "./views/a.js"; import * as b from "./views/b.js";';
  using app = createFixture({
    files: {
      "api.ts": "export function declare() { throw new Error('must never execute'); }",
      "views/a.ts": source,
      "views/b.ts": source,
      "views/other.ts": "function declare(){} export const same = declare();",
      "other.ts": 'import {declare} from "./api.js"; export const ignored = declare();',
      "main.ts": `${imports}\nexport const items = {one:[a,b.same], two:[a]};`,
    },
  });
  const project = readProject({ root: app.root, scope: [slots.file] });
  const entries = getExports(project, { from: "views/**", initializedBy: factory });
  assert.deepEqual(entries.map((item) => item.file).toSorted(), ["views/a.ts", "views/b.ts"]);
  const references = getReferences(project, slots);
  assert.ok("get" in references);
  assert.equal(references.get({ file: "views/a.ts", name: "same" }).length, 2);
  assert.equal(references.get({ file: "views/b.ts", name: "same" }).length, 1);
  assert.deepEqual(references.get({ file: "other.ts", name: "same" }), []);
  assert.deepEqual(getReferences(project, { ...slots, name: "missing" }), { error: undefined });
  assert.throws(
    () => getExports(project, { initializedBy: { ...factory, name: "wrong" } }),
    /Cannot find the factory/,
  );
  const opaque = readProject({
    root: app.root,
    edits: { "main.ts": `${imports}\nexport const items = [a,...rest];` },
  });
  const result = getReferences(opaque, slots);
  assert.ok("error" in result);
  assert.equal(result.error?.line, 2);
});
