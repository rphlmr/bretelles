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
  assert.throws(
    () => resolveImport(project, request),
    /app\.ts.*pkg.*app\.mts.*app\.cts.*specifierAt/,
  );
  assert.equal(resolveImport(project, { ...request, kind: "import" }), "app.mts");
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

await test("resolution selects the literal before the phase and rejects competing targets", () => {
  const from = "app.ts";
  const specifier = "#db";
  const type = "legacy.cts";
  const value = "modern.mts";
  using app = createFixture({
    files: {
      "package.json": JSON.stringify({
        type: "module",
        imports: {
          "#db": { import: "./modern.mts", require: "./legacy.cts" },
          "#mixed": { types: "./legacy.cts", import: "./modern.mts" },
        },
      }),
      [from]: [
        'import { type DB } from "#db";',
        'import type { DB as Legacy } from "#db" with { "resolution-mode": "require" };',
        'import type { DB as Modern } from "#db" with { "resolution-mode": "import" };',
        'import type { DB as Default } from "#db";',
        'import { open, type DB as Schema } from "#mixed";',
      ].join("\r\n"),
      [value]: "export type DB = number; export const open = () => 1;",
      [type]: "export type DB = string; export declare const open: () => number;",
    },
  });
  const project = readProject({ root: app.root });
  const query = { from, specifier, kind: "import", phase: "type" } as const;
  const [first, second, third, , mixed] = project.imports();
  assert.ok(first?.specifierAt && second?.specifierAt && third?.specifierAt);
  assert.deepEqual(second.specifierAt, { file: from, line: 2, column: 35 });
  assert.equal(resolveImport(project, { ...query, specifierAt: first.specifierAt }), undefined);
  assert.equal(resolveImport(project, { ...query, specifierAt: second.specifierAt }), type);
  assert.equal(resolveImport(project, { ...query, specifierAt: third.specifierAt }), value);
  assert.equal(resolveImport(project, { ...query, resolutionMode: "require" }), type);
  assert.equal(resolveImport(project, { ...query, resolutionMode: "import" }), value);
  assert.equal(
    resolveImport(project, { ...query, resolutionMode: "import", specifierAt: second.specifierAt }),
    undefined,
  );
  assert.ok(mixed?.specifierAt);
  const shared = { from, specifier: "#mixed", specifierAt: mixed.specifierAt };
  assert.throws(() => resolveImport(project, shared), /phase/);
  assert.equal(resolveImport(project, { ...shared, phase: "type" }), type);
  assert.equal(resolveImport(project, { ...shared, phase: "runtime" }), value);
  assert.throws(() => resolveImport(project, query), /specifierAt/);
  assert.throws(
    () => resolveImport(project, { ...query, specifierAt: { file: from, line: 7, column: 1 } }),
    /snapshot/,
  );
});

await test("factory queries use the public default name for direct and namespace imports", () => {
  const file = "api.ts";
  using app = createFixture({
    files: {
      [file]: "export default function create() {}",
      "consumer.ts": `import use from "./api.js";
        import {default as make} from "./api.js";
        import * as api from "./api.js";
        export const first = use(), second = make(), third = api.default();`,
    },
  });

  for (const declaration of [
    "export default function create() {}",
    "export default function() {}",
    "export default () => ({});",
    "function create() {} export default create;",
    "function create() {} export { create as default };",
  ]) {
    const project = readProject({ root: app.root, edits: { [file]: declaration } });
    const initializedBy = { file, name: "default" };
    const entries = getExports(project, { initializedBy });
    assert.deepEqual(
      entries.map(({ name }) => name),
      ["first", "second", "third"],
      declaration,
    );
    assert.deepEqual(entries, project.exports({ initializedBy }));
    assert.throws(
      () => getExports(project, { initializedBy: { file, name: "create" } }),
      /Cannot find the factory export "create"/,
    );
  }

  for (const declaration of ["export default class Model {}", "export default class {}"]) {
    const project = readProject({
      root: app.root,
      edits: { [file]: declaration, "consumer.ts": 'import Model from "./api.js"; new Model();' },
    });
    assert.deepEqual(readModule(project, file)?.declarations, new Set(["default"]));
  }
});

await test("factory queries see through TypeScript syntax but never evaluate a callee", () => {
  const initializedBy = { file: "api.ts", name: "default" };
  using app = createFixture({
    files: {
      "api.ts": "export default function make<T>() { return {}; }",
      "pages.ts": [
        'import make from "./api.js"; import * as api from "./api.js";',
        "export const generic = (make<string>)(), cast = (<typeof make>make)();",
        "export const namespace = (api as typeof api).default!();",
        "export const asserted = (api.default satisfies typeof make)();",
        'export const element = (api)["default"](), template = api[`default`]();',
        'const key = "default"; const wrap = <F,>(fn: F) => fn;',
        "export const computed = api[key](), dynamic = api[`${key}`](), wrapped = wrap(make)();",
      ].join("\n"),
    },
  });
  const project = readProject({ root: app.root });
  const entries = getExports(project, { initializedBy });
  assert.deepEqual(
    entries.map(({ name }) => name),
    ["generic", "cast", "namespace", "asserted", "element", "template"],
  );
});

await test("method registries retain wrapped links and report unresolved arguments", () => {
  using app = createFixture({
    files: {
      "pages.ts": "export const cart = {};",
      "routes.ts": [
        'import { cart } from "./pages.js"; import * as pages from "./pages.js";',
        "interface Chain { add(value: unknown): Chain } declare const router: Chain;",
        'export const chain = (router["add"]((cart)!) as Chain)',
        '  .add((pages)["cart"] as typeof cart) satisfies Chain;',
        'const key = "cart";',
        "export const computed = router.add(pages[key]);",
        "export const wrapped = router.add(Object(cart));",
      ].join("\n"),
    },
  });
  const project = readProject({ root: app.root });
  const lookup = (name: string) =>
    getReferences(project, { file: "routes.ts", name, method: "add" });
  const chain = lookup("chain");
  assert.ok("get" in chain);
  const found = chain.get({ file: "pages.ts", name: "cart" });
  assert.deepEqual(
    found.map(({ line }) => line),
    [3, 4],
  );
  assert.ok("error" in lookup("computed"));
  assert.ok("error" in lookup("wrapped"));
});

await test("local calls use an unambiguous export and never an unrelated namesake", () => {
  using app = createFixture({
    files: {
      "direct.ts": "export default function create() {} export const a = create();",
      "assigned.ts": "function create() {} export const a = create(); export default create;",
      "aliased.ts": "function create() {} export { create as make }; export const a = create();",
      "both.ts":
        "export default function create() {} export { create }; export const a = create();",
      "multiple.ts":
        "function create() {} export { create as make, create as build }; export const a = create();",
      "other.ts":
        "function make() {} function create() {} export { make as create }; export const a = create();",
    },
  });
  const project = readProject({ root: app.root });
  const names = (file: string, name: string) =>
    getExports(project, { initializedBy: { file, name } }).map((entry) => entry.name);
  assert.deepEqual(names("direct.ts", "default"), ["a"]);
  assert.deepEqual(names("assigned.ts", "default"), ["a"]);
  assert.deepEqual(names("aliased.ts", "make"), ["a"]);
  assert.deepEqual(names("both.ts", "create"), ["a"]);
  assert.deepEqual(names("both.ts", "default"), []);
  assert.deepEqual(names("multiple.ts", "make"), []);
  assert.deepEqual(names("multiple.ts", "build"), []);
  assert.deepEqual(names("other.ts", "create"), []);
});

await test("registry entries resolve local aliases and reject ambiguous references", () => {
  const file = "api.ts";
  const source = "function a() {} function make() {} export { a as make };";
  using app = createFixture({ files: { [file]: source } });

  for (const entry of ["a", "make"]) {
    const project = readProject({
      root: app.root,
      edits: { [file]: `${source} export const list = [${entry}];` },
    });
    const result = getReferences(project, { file, name: "list" });

    if (entry === "a") {
      assert.ok("get" in result);
      assert.equal(result.get({ file, name: "make" }).length, 1);
    } else {
      assert.ok("error" in result);
    }
  }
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
