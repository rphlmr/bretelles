import assert from "node:assert/strict";
import { test } from "node:test";
import { readProject } from "../index.ts";
import { createFixture } from "../testing.ts";
import { buildGraph, cycleFiles, findCycles, findReferenceIssues } from "../plugin.ts";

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

await test("runtime imports across mixed wildcard exports keep their cycle and skip type-only ambiguity", () => {
  const caller = "shop/main.ts";
  const relay = "bridge.ts";
  const value = 'export * from "./tax/public.js";';
  const types = 'export type * from "./other/public.js";';
  using app = createFixture({
    files: {
      [caller]:
        'import { run, type Fee } from "../bridge.js"; export const go = () => run(); export type F = Fee;',
      [relay]: value + types,
      "tax/public.ts": "export const run = () => 1; export type Fee = number;",
      "tax/use.ts": 'import { go } from "../shop/main.js"; go();',
      "other/public.ts": "export type Rate = number;",
      "other/extra.ts": "export {};",
      "unrelated/index.ts": "export {};",
    },
  });
  const query = {
    groupBy: (file: string) => (file.includes("/") ? file.split("/")[0] : undefined),
    followReexports: true,
    includeTypes: false,
  };
  const all = { ...query, includeTypes: true };

  for (const [source, selected] of [
    [value + types, caller],
    [types + value, "tax/public.ts"],
  ] as const) {
    const project = readProject({ root: app.root, scope: [selected], edits: { [relay]: source } });
    const issues = [...findCycles(project, query)];
    assert.equal(issues.length, 1);
    const [issue] = issues;
    assert.ok(issue?.kind === "cycle");
    assert.equal(issue.cycle.phase, "runtime");
    assert.deepEqual(issue.cycle.path, ["shop", "tax", "shop"]);
    assert.deepEqual([...cycleFiles(project, query)], [issue.at.file]);
    assert.equal(buildGraph(project, query).ambiguous[0]?.phase, "type");
  }

  const selected = "other/extra.ts";
  const onlyType = readProject({ root: app.root, scope: [selected] });
  assert.deepEqual([...findCycles(onlyType, query)], []);
  assert.deepEqual([...cycleFiles(onlyType, query)], []);
  const [ambiguity] = findCycles(onlyType, all);
  assert.ok(ambiguity?.kind === "ambiguous");
  assert.equal(ambiguity.phase, "type");
  assert.equal(ambiguity.related, selected);
  assert.deepEqual([...cycleFiles(onlyType, all)], [caller]);
  const unrelated = readProject({ root: app.root, scope: ["unrelated"] });
  assert.deepEqual([...findCycles(unrelated, all)], []);
  assert.deepEqual([...cycleFiles(unrelated, all)], []);
});

await test("cyclic relays report one ambiguity at the first uncertain hop for each import", () => {
  const file = "shop/main.ts";
  const bridge = "bridge.ts";
  const relay = "relay.ts";
  using app = createFixture({
    files: {
      [file]: 'import type { Foo } from "../bridge.js"; export type Row = Foo;',
      [bridge]: 'export type { Foo } from "./relay.js";',
      [relay]: 'export * from "./again.js"; export * from "./tax/public.js";',
      "again.ts": 'export * from "./relay.js"; export * from "./other/public.js";',
      "tax/public.ts": "export type Foo = string; export const id = 1;",
      "other/public.ts": "export const total = 2;",
    },
  });
  const query = {
    groupBy: (path: string) => (path.includes("/") ? path.split("/")[0] : undefined),
    followReexports: true,
    includeTypes: true,
  };
  const runtime = { ...query, includeTypes: false };
  const project = readProject({ root: app.root, scope: [relay] });
  const [issue] = findCycles(project, query);
  assert.ok(issue?.kind === "ambiguous");
  assert.equal(issue.phase, "type");
  assert.equal(issue.via, relay);
  assert.deepEqual([...cycleFiles(project, query)], [file]);
  assert.deepEqual([...cycleFiles(project, runtime)], []);

  const mixed = readProject({
    root: app.root,
    scope: ["other"],
    edits: {
      [file]: 'import { type Foo, id, total } from "../bridge.js";',
      [bridge]: 'export { type Foo, id, total } from "./relay.js";',
    },
  });
  const issues = [...findCycles(mixed, query)];
  assert.equal(issues.length, 1);
  const [both] = issues;
  assert.ok(both?.kind === "ambiguous");
  assert.equal(both.phase, "runtime");
  assert.equal(both.via, relay);
  assert.equal(both.related, "other/public.ts");
  assert.deepEqual([...findCycles(mixed, runtime)], issues);
  assert.deepEqual([...cycleFiles(mixed, runtime)], [file]);
});
