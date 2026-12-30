import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { readProject } from "../index.ts";
import { createFixture } from "../testing.ts";
import {
  definePlugin,
  defineRule,
  defineRules,
  firstMatchingImport,
  noImports,
  onFile,
  onEach,
  onImport,
  onProject,
  type NativeContext,
  type PluginProject,
} from "../plugin.ts";

function host(file: string, root = "/project") {
  const reports: Parameters<NativeContext["report"]>[0][] = [];
  const context: NativeContext = {
    filename: join(root, file),
    cwd: root,
    sourceCode: { getScope: () => ({ upper: null, set: new Map() }) },
    report: (issue) => reports.push(issue),
  };

  return { context, reports };
}

await test("the native config controls activation, while guidelines are accessible without a scan", () => {
  const rule = defineRule({
    name: "separate",
    guideline: "Keep the parts separate.",
    rule: onImport(() => undefined),
  });
  assert.throws(() => definePlugin({ name: "app", rules: [rule, rule] }), /Duplicate/);

  for (const helper of [onImport, onProject]) {
    assert.throws(() => Reflect.apply(helper, undefined, [async () => {}]), /synchronous/);
    assert.throws(() => Reflect.apply(helper, undefined, [async function* () {}]), /synchronous/);
  }

  assert.throws(() => Reflect.apply(onImport, undefined, [function* () {}]), /synchronous/);
  assert.throws(() => defineRule({ ...rule, name: "app/separate" }), /short rule name/);
  assert.throws(() => defineRule({ ...rule, guideline: "" }), /guideline/);
  const ambiguous = { name: "app", rules: [rule], sources: {}, project: () => readProject({}) };
  assert.throws(() => Reflect.apply(definePlugin, undefined, [ambiguous]), /sources or a custom/);
  assert.throws(
    () => definePlugin({ name: "app", rules: [rule], sources: { include: [] } }),
    /include/,
  );
  const plugin = definePlugin({
    name: "app",
    rules: [rule],
    project() {
      throw new Error("unexpected scan");
    },
  });
  assert.equal(plugin.guidelines.separate?.guideline, rule.guideline);
  assert.equal(Object.keys(plugin.rules).length, 1);
  assert.deepEqual(plugin.rules.separate?.create(host("../other/a.ts").context), {});
  plugin.rules.separate?.create(host("a.ts").context).Program?.({ type: "Program" });
});

await test("known indexed helpers require a source declaration or a loader before linting", () => {
  for (const rule of [onProject(() => []), onFile(() => undefined), noImports(() => true)]) {
    assert.throws(
      () =>
        definePlugin({
          name: "shop",
          rules: defineRules({ access: { guideline: "Check the scope.", rule } }),
        }),
      /Provide sources or a project loader for "shop\/access"/,
    );
  }
});

await test("onImport keeps unparsed local targets and excludes removed targets", () => {
  using app = createFixture({
    files: { "src/app.ts": 'import "./db.js";', "src/db.ts": "export {};" },
  });

  for (const excluded of [true, false]) {
    const sources = excluded ? { exclude: ["src/db.ts"] } : { analyze: ["src/app.ts"] };
    const plugin = definePlugin({
      name: "app",
      sources,
      rules: defineRules({
        imports: { guideline: "Check the target.", rule: onImport(({ to }) => to) },
      }),
    });
    const { context, reports } = host("src/app.ts", app.root);
    plugin.rules.imports.create(context).ImportDeclaration?.({
      type: "ImportDeclaration",
      source: { type: "Literal", value: "./db.js" },
    });
    assert.deepEqual(
      reports.map((issue) => issue.message),
      excluded ? [] : ["src/db.ts"],
    );
  }
});

await test("native rules keep their host object, metadata and hooks alongside Bretelles helpers", () => {
  const native = {
    meta: { type: "suggestion", hasSuggestions: true, schema: [{ type: "string" }] },
    createOnce() {
      return { before: () => true };
    },
  };
  const entry = defineRule({ name: "example", guideline: "Use the public API.", rule: native });
  const plugin = definePlugin({
    name: "app",
    rules: [
      entry,
      ...defineRules({
        other: { guideline: "Read the declaration.", rule: native },
        helper: { guideline: "Import from the entry.", rule: onImport(() => undefined) },
      }),
    ],
  });

  assert.equal(plugin.rules.example, native);
  assert.equal(plugin.rules.other, native);
  assert.ok(plugin.rules.other.createOnce().before());
  assert.equal(typeof plugin.rules.helper.create, "function");
  assert.deepEqual(plugin.guidelines.example, { guideline: entry.guideline });
  assert.throws(() => definePlugin({ name: "app", rules: [entry, entry] }), /Duplicate/);

  for (const invalid of [{}, { create: 42 }, { createOnce: async () => ({}) }]) {
    assert.throws(
      () => Reflect.apply(defineRule, undefined, [{ ...entry, rule: invalid }]),
      /native/,
    );
  }

  const { name, guideline } = entry;
  const create = onImport(() => undefined);
  // @ts-expect-error Complete host objects belong under rule.
  assert.throws(() => defineRule({ name, guideline, native }), /Unknown "native"/);
  // @ts-expect-error Helpers use the same key as host objects.
  assert.throws(() => defineRules({ example: { guideline, create } }), /Unknown "create"/);

  for (const extra of [{ create }, { native }]) {
    assert.throws(() => defineRule({ ...entry, ...extra }), /Use guideline and rule/);
  }
});

await test("loads one index per root and runs each query once, independent of file order and reset", () => {
  const files = new Set(["a.js", "b.js"]);
  const project: PluginProject = { files, selected: files, modules: new Map() };
  let loads = 0,
    queries = 0;
  const check = defineRule({
    name: "probe",
    guideline: "Inspect the reference.",
    rule: onProject(function* () {
      queries++;
      const at = { file: "a.js", line: 2, column: 5 };
      yield* [{ at, message: "Duplicate." }];
      Object.assign(at, { file: "b.js", line: 1, column: 1 });
      yield { at, message: "Missing." };
      at.column = 0;
    }),
  });
  const plugin = definePlugin({
    name: "app",
    rules: [
      check,
      {
        ...check,
        name: "other",
        rule: onProject(() => {
          queries++;
          return [];
        }),
      },
    ],
    project: () => {
      loads++;
      return project;
    },
  });
  const a = host("a.js");
  const b = host("b.js");
  function visit({ context }: ReturnType<typeof host>) {
    for (const entry of Object.values(plugin.rules))
      entry.create(context).Program?.({ type: "Program" });
  }
  assert.equal(loads, 0);
  visit(b);
  visit(a);
  assert.equal(loads, 1);
  assert.equal(queries, 2);
  const first = { line: 1, column: 0 };
  assert.deepEqual(b.reports, [{ loc: { start: first, end: first }, message: "Missing." }]);
  const start = { line: 2, column: 4 };
  assert.deepEqual(a.reports, [{ loc: { start, end: start }, message: "Duplicate." }]);
  visit(host("a.js", "/other"));
  assert.equal(loads, 2);
  assert.equal(queries, 4);
  plugin.reset();
  visit(b);
  assert.equal(loads, 3);
  assert.equal(queries, 6);
});

await test("an import-only plugin can use its own resolver without creating a project", () => {
  const { context, reports } = host("src/app.ts");
  const visited: string[] = [];
  const plugin = definePlugin({
    name: "example",
    resolve: ({ from, specifier }) =>
      from === "src/app.ts" && specifier === "@core" ? "core/api.ts" : undefined,
    rules: [
      defineRule({
        name: "imports",
        guideline: "Use the entry.",
        rule: onImport(({ to, kind }) => {
          visited.push(`${kind}:${to}`);
          return kind === "type" ? undefined : "Private.";
        }),
      }),
    ],
  });
  const listeners = plugin.rules.imports?.create(context);
  const source = { type: "Literal", value: "@core" };
  listeners?.ImportDeclaration?.({ type: "ImportDeclaration", source });
  listeners?.TSImportType?.({
    type: "TSImportType",
    argument: { type: "TSLiteralType", literal: source },
  });
  listeners?.ExportNamedDeclaration?.({ type: "ExportNamedDeclaration" });
  listeners?.ImportExpression?.({
    type: "ImportExpression",
    source: { type: "Identifier", name: "notStatic" },
  });
  listeners?.ImportDeclaration?.({
    type: "ImportDeclaration",
    source: { type: "Literal", value: "external" },
  });
  assert.deepEqual(visited, ["import:core/api.ts", "type:core/api.ts"]);
  assert.deepEqual(reports, [{ node: source, message: "Private." }]);
});

function literal(value: string) {
  return { type: "Literal", value };
}

await test("custom resolvers and visitors receive the same literal position and explicit mode", () => {
  const from = "src/app.ts";
  const { context, reports } = host(from);
  const plugin = definePlugin({
    name: "example",
    resolve: ({ specifierAt, resolutionMode }) =>
      `${specifierAt?.file}:${specifierAt?.line}:${specifierAt?.column}:${resolutionMode}`,
    rules: defineRules({
      modes: {
        guideline: "Check the mode.",
        rule: onImport(
          ({ to, specifierAt, resolutionMode }) =>
            `${to} -> ${specifierAt?.column}:${resolutionMode}`,
        ),
      },
    }),
  });
  const listeners = plugin.rules.modes.create(context);
  const source = { ...literal("pkg"), loc: { start: { line: 4, column: 12 } } };
  const key = literal("resolution-mode");
  const attribute = { type: "ImportAttribute", key, value: literal("require") };
  listeners.ImportDeclaration?.({
    type: "ImportDeclaration",
    importKind: "type",
    source,
    attributes: [attribute],
  });
  listeners.TSImportType?.({
    type: "TSImportType",
    source,
    options: {
      type: "ObjectExpression",
      properties: [
        {
          type: "Property",
          key: { type: "Identifier", name: "with" },
          value: {
            type: "ObjectExpression",
            properties: [{ type: "Property", key, value: literal("import") }],
          },
        },
      ],
    },
  });
  assert.deepEqual(
    reports.map(({ message }) => message),
    ["src/app.ts:4:13:require -> 13:require", "src/app.ts:4:13:import -> 13:import"],
  );
});

await test("rejects malformed or asynchronous results without emitting or caching partial findings", () => {
  const { context, reports } = host("a.js");
  const files = new Set(["a.js"]);
  const at = { file: "a.js", line: 1, column: 1 };
  const valid = { at, message: "Missing." };
  let result: unknown;
  const plugin = definePlugin({
    name: "app",
    project: () => ({ files, selected: files, modules: new Map() }),
    resolve: () => "a.js",
    rules: [
      {
        name: "project",
        guideline: "Check the registry.",
        rule: Reflect.apply(onProject, undefined, [() => result]),
      },
      {
        name: "imports",
        guideline: "Use the public API.",
        rule: Reflect.apply(onImport, undefined, [() => result]),
      },
    ],
  });
  const project = plugin.rules.project.create(context);
  const imports = plugin.rules.imports.create(context);
  const run = () => project.Program?.({ type: "Program" });
  const visit = () =>
    imports.ImportDeclaration?.({
      type: "ImportDeclaration",
      source: { type: "Literal", value: "./a.js" },
    });

  for (result of [false, null, "", valid, Promise.reject(new Error("Async."))]) {
    assert.throws(run, /iterable/);
    assert.throws(visit, /message/);
  }

  result = undefined;
  assert.throws(run, /iterable/);

  for (const invalid of [
    null,
    Promise.reject(new Error("Async issue.")),
    { ...valid, message: " " },
    { ...valid, at: "a.js" },
    { ...valid, at: { ...at, column: 0 } },
    { ...valid, related: "unknown.js" },
    { ...valid, related: { ...at, line: -1 } },
  ]) {
    result = [valid, invalid];
    assert.throws(run, TypeError);
  }

  result = (function* () {
    yield valid;
    return [valid];
  })();
  assert.throws(run, /yield/);
  assert.deepEqual(reports, []);
  result = [valid];
  run();
  assert.equal(reports.length, 1);
});

await test("native rule groups keep short IDs and reject ambiguous or asynchronous definitions", () => {
  const local = { guideline: "Check.", rule: onFile(() => undefined) };
  assert.throws(() => defineRules({ "app/nested": local }), /short rule name/);
  const ambiguous = { ...local, name: "duplicate" };
  assert.throws(() => defineRules({ local: ambiguous }), /only guideline and rule/);
  assert.throws(() => firstMatchingImport(defineRules({ local })), /indexed import/);
  assert.throws(
    () => Reflect.apply(defineRules, undefined, [{ local: { ...local, rule: async () => ({}) } }]),
    /synchronous helper/,
  );
  assert.throws(
    () => Reflect.apply(onEach, undefined, ["signatures", function* () {}]),
    /synchronous/,
  );
});

await test("only active import rules compete, in policy order and independently for each dependency", () => {
  using fixture = createFixture({
    files: {
      "view.ts": 'import "./private.js";\nimport "external";',
      "private.ts": "export {};",
    },
  });
  const project = readProject({ root: fixture.root });
  const rules = firstMatchingImport(
    defineRules({
      specific: {
        guideline: "Choose the public API.",
        rule: noImports({ from: "view.ts", to: "private.ts" }),
      },
      general: { guideline: "Check the boundary.", rule: noImports(() => true) },
    }),
  );
  const plugin = definePlugin({ name: "shop", rules, project: () => project });
  function visit(enabled: readonly ("specific" | "general")[]) {
    const program = { type: "Program" };
    const active = enabled.map((key) => {
      const { context, reports } = host("view.ts", fixture.root);
      return { key, reports, visit: plugin.rules[key].create(context) };
    });

    for (const entry of active) entry.visit.Program?.(program);

    for (const entry of active) entry.visit["Program:exit"]?.(program);

    return active.map(({ key, reports }) => [key, reports.length]);
  }
  assert.deepEqual(visit(["general", "specific"]), [
    ["general", 1],
    ["specific", 1],
  ]);
  assert.deepEqual(visit(["general"]), [["general", 2]]);
  assert.deepEqual(visit(["specific"]), [["specific", 1]]);
});
