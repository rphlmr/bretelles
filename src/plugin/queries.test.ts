import assert from "node:assert/strict";
import { test } from "node:test";
import { readProject } from "../index.ts";
import { createFixture } from "../testing.ts";
import { buildGraph, findCycles, findReferenceIssues } from "../plugin.ts";

await test("the project chooses how many references it expects and controls the selected sources", () => {
  const query = {
    from: "features/**",
    createdBy: { file: "factory.ts", name: "feature" },
    in: { file: "app.ts", name: "routes" },
    count: 2,
  };
  using app = createFixture({
    files: {
      "factory.ts": "export function feature() {}",
      "features/page.ts": 'import {feature} from "../factory.js"; export const page=feature();',
      "features/menu.ts": 'import {feature} from "../factory.js"; export const menu=feature();',
      "app.ts": 'import {page} from "./features/page.js"; export const routes = [page,page];',
    },
  });
  function issues(file: string) {
    return [...findReferenceIssues(readProject({ root: app.root, scope: [file] }), query)];
  }
  assert.deepEqual(issues("features/page.ts"), []);

  for (const file of ["app.ts", "factory.ts", "features/menu.ts"]) {
    const findings = issues(file);
    assert.equal(findings.length, 1);
    const first = findings[0];
    assert.ok(first?.kind === "count");
    assert.equal(first.entry.name, "menu");
    assert.deepEqual(first.references, []);
  }

  const project = readProject({
    root: app.root,
    edits: { "app.ts": "export const routes = [...pages];" },
  });
  const problems = [...findReferenceIssues(project, query)];
  assert.deepEqual(
    problems.map(({ kind }) => kind),
    ["unverifiable"],
  );
  assert.throws(() => [...findReferenceIssues(project, { ...query, count: -1 })], /non-negative/);
});

await test("projects decide how to group files, follow relays and include types", () => {
  using app = createFixture({
    files: {
      "shop/use.ts": 'import type {Total} from "../bridge.js";',
      "shop/api.ts": "export const price=1;",
      "bridge.ts": 'export type {Fee as Total} from "./tax/api.js";',
      "tax/api.ts": "export interface Fee {}",
      "tax/reader.ts": 'import {price} from "../shop/api.js";',
    },
  });
  const project = readProject({ root: app.root, scope: ["bridge.ts"] });
  const options = {
    groupBy: (file: string) => (file.includes("/") ? file.split("/")[0] : undefined),
    followReexports: true,
    includeTypes: true,
  };
  assert.deepEqual(buildGraph(project).cycles({ includeTypes: true }), []);
  assert.deepEqual([...findCycles(project, { ...options, includeTypes: false })], []);
  assert.deepEqual([...findCycles(project, { ...options, followReexports: false })], []);
  const [issue] = findCycles(project, options);
  assert.ok(issue?.kind === "cycle");
  assert.deepEqual(issue.cycle.via, ["bridge.ts"]);
  assert.deepEqual(issue.cycle.path, ["shop", "tax", "shop"]);
  assert.equal(issue.cycle.phase, "type");
});

await test("a selected re-export links an ambiguous relay back to the original importer", () => {
  using app = createFixture({
    files: {
      "shop/use.ts": 'import {total} from "../api.js";',
      "api.ts": 'export {total} from "./bridge.js";',
      "bridge.ts": 'export * from "./tax/read.js"; export * from "./fee/read.js";',
      "tax/read.ts": "export const total = 1;",
      "fee/read.ts": "export const total = 2;",
    },
  });
  const project = readProject({ root: app.root, scope: ["api.ts"] });
  const [issue] = findCycles(project, {
    groupBy: (file) => (file.includes("/") ? file.split("/")[0] : undefined),
    followReexports: true,
    includeTypes: true,
  });
  assert.ok(issue?.kind === "ambiguous");
  assert.equal(issue.at.file, "shop/use.ts");
  assert.equal(issue.via, "bridge.ts");
  assert.equal(issue.related, "api.ts");
});
