import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compareBaseline, formatBaseline, parseBaseline } from "../adoption.ts";
import {
  createMessageFormatter,
  definePreset,
  defineProject,
  defineRules,
  files,
  imports,
} from "../index.ts";
import { testProject, testRule } from "../testing.ts";
import { makeProject, makeWorkspace } from "../../test/project/fixture.ts";

const ui = "src/ui/orders.ts";
const main = "src/main/process.ts";
const service = "src/services/orders.public.ts";
const database = "src/database/client.public.ts";
const via = 'import "../services/orders.public.ts";';
const read = 'import "../database/client.public.ts";';
const sources = { [ui]: via, [main]: via, [service]: read, [database]: "export const total = 42;" };
const id = "renderer/no-database";
const rule = {
  kind: "forbid-reachable-import",
  from: files({ under: "src/ui" }),
  target: imports({ to: files({ under: "src/database" }) }),
  traversal: "runtime",
  message: "Use the orders IPC client.",
} as const;
const group = defineRules({ [id]: rule });
const byMember = { ...rule, members: ["query"] };
// @ts-expect-error A path has no binding identity, even when passed via a variable.
defineRules({ [id]: byMember });
// @ts-expect-error Choose a traversal. A direct rule's phase is ambiguous on a path.
defineRules({ [id]: { ...rule, phase: "type" } });
defineRules("forbid-reachable-import", {
  // @ts-expect-error The traversal must be explicit.
  [id]: { from: rule.from, target: rule.target, message: rule.message },
});
const policy = defineProject({ presets: [definePreset({ rules: [group] })] });
const direct = defineProject({
  rules: [
    defineRules({
      [id]: { kind: "forbid-import", from: rule.from, target: rule.target, message: rule.message },
    }),
  ],
});

testRule(group, {
  project: policy,
  id,
  valid: [
    { ...sources, [ui]: "" },
    { ...sources, [service]: "" },
  ],
  invalid: [{ files: sources, at: [{ file: ui, line: 1 }] }],
});
const at = [{ file: ui, line: 1, code: "restricted_path", ruleId: id }] as const;
testProject(policy, {
  name: "the same constraint covers direct imports and a lazy chain",
  valid: [{ ...sources, [ui]: 'import type {total} from "../database/client.public.ts";' }],
  invalid: [
    { files: { ...sources, [ui]: read }, at },
    {
      files: {
        ...sources,
        [ui]: 'void import("../services/orders.public.ts");',
        [service]: 'import "./barrel.ts";',
        "src/services/barrel.ts": 'export * from "../database/client.public.ts";',
      },
      at,
    },
  ],
});

await describe("reachable imports", async () => {
  await it("uses the complete graph, attributes the first hop and filters the selected witness", () => {
    using app = makeProject(sources);
    const root = app.root;
    const { issues } = policy.inspect({ root });
    assert.deepEqual(issues, [
      {
        file: ui,
        line: 1,
        column: 1,
        ruleId: id,
        code: "restricted_path",
        traversal: "runtime",
        target: database,
        message: rule.message,
        route: [ui, service, database],
        steps: [
          {
            line: 1,
            column: 1,
            specifier: "../services/orders.public.ts",
            phase: "runtime",
            resolution: "source",
          },
          {
            line: 1,
            column: 1,
            specifier: "../database/client.public.ts",
            phase: "runtime",
            resolution: "source",
          },
        ],
      },
    ]);
    for (const file of [ui, service, database]) {
      assert.deepEqual(policy.inspect({ root, scope: [file] }).issues, issues);
    }
    assert.deepEqual(policy.inspect({ root, scope: [main] }).issues, []);
    assert.deepEqual(direct.inspect({ root }).issues, []);
    app.write(ui, read);
    assert.equal(direct.inspect({ root }).issues[0]?.code, "restricted_import");
  });

  await it("orders equal paths by target, deduplicates diamonds and accepts a shorter path later", () => {
    const cache = "src/cache/read.public.ts";
    const loadCache = 'import "../cache/read.public.ts";';
    using app = makeProject({ ...sources, [cache]: read, [ui]: [via, loadCache, via].join("\n") });
    const { root } = app;
    const scan = () => policy.inspect({ root }).issues;
    assert.deepEqual(
      scan().map((i) => [i.route, i.line]),
      [[[ui, cache, database], 2]],
    );
    assert.deepEqual(policy.inspect({ root, scope: [service] }).issues, []);
    app.write(ui, [loadCache, via].join("\n"));
    assert.deepEqual(scan()[0]?.route, [ui, cache, database]);
    app.write(ui, [loadCache, via, read].join("\n"));
    assert.deepEqual(
      scan().map((i) => [i.route, i.line]),
      [[[ui, database], 3]],
    );
  });

  await it("tests the last import even when another route to its target was exempt", () => {
    using app = makeProject({ ...sources, [ui]: read + via });
    const target = imports({ to: database, except: [{ from: ui }] });
    const project = defineProject({ rules: [defineRules({ [id]: { ...rule, target } })] });
    assert.deepEqual(
      project.inspect({ root: app.root }).issues.map((i) => i.route),
      [[ui, service, database]],
    );
  });

  await it("terminates on cycles while retaining file diagnostics and a real nonempty path to self", () => {
    using app = makeProject({
      ...sources,
      [service]: `${read}import "./loop.ts";`,
      "src/services/loop.ts": 'import "./orders.public.ts";',
    });
    const { issues } = policy.inspect({ root: app.root });
    assert.deepEqual(issues.map((i) => i.code).toSorted(), ["file_cycle", "restricted_path"]);
    assert.deepEqual(issues.find((i) => i.code === "restricted_path")?.route, [
      ui,
      service,
      database,
    ]);
    const self = defineProject({ rules: [defineRules({ [id]: { ...rule, target: ui } })] });
    app.write(ui, 'import "./orders.ts";');
    assert.deepEqual(
      self.inspect({ root: app.root }).issues.find((i) => i.code === "restricted_path")?.route,
      [ui, ui],
    );
  });

  await it("checks external leaves, takes one route per destination and keeps workspace exports traversable", () => {
    const workspace = makeWorkspace();
    using app = makeProject({
      ...workspace,
      "packages/labels/src/labels/api.ts": 'import "./local.ts";',
      "packages/labels/src/labels/local.ts":
        'import "pg"; import "pg/lib"; import "pg"; import "pg-old";',
    });
    const target = imports({ packages: ["pg"] });
    const project = defineProject({
      rules: [
        defineRules("forbid-reachable-import", {
          "editor/no-pg": {
            from: files({ under: "apps/editor" }),
            target,
            traversal: "runtime",
            message: "Use IPC.",
          },
        }),
      ],
    });
    const { issues } = project.inspect({ root: app.root });
    assert.deepEqual(
      issues.map((i) => i.route),
      ["pg", "pg/lib"].map((name) => [
        "apps/editor/src/font/use.ts",
        "packages/labels/src/labels/api.ts",
        "packages/labels/src/labels/local.ts",
        name,
      ]),
    );
    assert.deepEqual(
      project.discover({ root: app.root }).baseline.entries.map((e) => e.target),
      ["pg", "pg/lib"],
    );
  });

  await it("excludes type-only hops anywhere in runtime mode and includes mixed paths with all", () => {
    const all = defineProject({ rules: [defineRules({ [id]: { ...rule, traversal: "all" } })] });
    using app = makeProject(sources);
    const root = app.root;
    const first = 'import type {Order} from "../services/orders.public.ts";';
    const last = 'import type {Row} from "../database/client.public.ts";';
    for (const [origin, hop, phases] of [
      [first, read, ["type", "runtime"]],
      [via, last, ["runtime", "type"]],
      [first, last, ["type", "type"]],
    ] as const) {
      app.write(ui, origin);
      app.write(service, hop);
      assert.deepEqual(policy.inspect({ root }).issues, []);
      const [issue] = all.inspect({ root }).issues;
      assert.ok(issue?.code === "restricted_path");
      assert.deepEqual(
        issue.steps.map((step) => step.phase),
        phases,
      );
    }
  });

  await it("tracks origin and destination in the baseline independently of the chosen intermediate", () => {
    using app = makeProject(sources);
    const root = app.root;
    const before = policy.discover({ root });
    const baseline = parseBaseline(formatBaseline(before.baseline));
    assert.deepEqual(baseline.entries, [
      {
        code: "restricted_path",
        file: ui,
        ruleId: id,
        target: database,
        traversal: "runtime",
        external: false,
      },
    ]);
    app.write("src/cache/read.public.ts", read);
    app.write(ui, 'import "../cache/read.public.ts";');
    assert.equal(compareBaseline({ baseline, current: policy.discover({ root }) }).status, "clean");
    app.write("src/ui/other.ts", via);
    const change = compareBaseline({ baseline, current: policy.discover({ root }) });
    assert.equal(change.status, "regression");
    assert.deepEqual(
      change.added.map((o) => o.file),
      ["src/ui/other.ts"],
    );
  });

  await it("keeps local and preset obligations separate and distinguishes the first hop from a direct import", () => {
    using app = makeProject(sources);
    const project = defineProject({
      rules: [defineRules({ "app/other": rule })],
      presets: [definePreset({ rules: [group] })],
    });
    const check = () => {
      const report = project.inspect({ root: app.root });
      const format = createMessageFormatter(report, {
        restricted_path: ({ issue, from, to, dependency, direct: edge }) => {
          assert.equal(from?.file, ui);
          assert.equal(to?.file, database);
          assert.equal(dependency?.target, issue.route[1]);
          return edge ? "direct" : "indirect";
        },
      });
      return report.issues.map((issue) => ["ruleId" in issue && issue.ruleId, format(issue)]);
    };
    assert.deepEqual(check(), [
      ["app/other", "indirect"],
      [id, "indirect"],
    ]);
    app.write(ui, read);
    assert.deepEqual(check(), [
      ["app/other", "direct"],
      [id, "direct"],
    ]);
  });

  await it("matches builtins and keeps unknown destinations and computed loads out of the route", () => {
    using app = makeProject({ ...sources, [service]: 'import "node:fs";' });
    const project = defineProject({
      rules: [defineRules({ [id]: { ...rule, target: imports({ builtin: true }) } })],
    });
    const scan = () => project.inspect({ root: app.root });
    assert.deepEqual(
      scan().issues.map((issue) => issue.route),
      [[ui, service, "node:fs"]],
    );
    app.write(service, 'import "../database/missing.ts"; void import(name);');
    const unresolved = defineProject({
      rules: [defineRules({ [id]: { ...rule, target: "../database/missing.ts" } })],
    });
    assert.deepEqual(
      unresolved.inspect({ root: app.root }).issues.map((issue) => issue.code),
      ["unresolved_import", "dynamic_import"],
    );
  });

  await it("reports invalid combinations against the named project rule", () => {
    using app = makeProject(sources);
    for (const invalid of [
      { members: ["query"] },
      { phase: "type" },
      { traversal: "indirect" },
      { message: () => "No." },
      { from: undefined },
    ]) {
      const broken = defineProject({
        // @ts-expect-error JavaScript callers must get the rule ID in validation errors.
        rules: [defineRules({ [id]: { ...rule, ...invalid } })],
      });
      assert.throws(() => broken.inspect({ root: app.root }), /renderer\/no-database/);
    }
  });
});
