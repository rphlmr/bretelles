import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { makeProject } from "../../test/project/fixture.ts";
import { defineProject, defineRules, files, imports, type Rule } from "../index.ts";
import { workflows } from "../presets.ts";

const ui = "src/ui/orders.ts";
const other = "src/views/orders.ts";
const db = "src/db/read.public.ts";
const base = {
  kind: "forbid-import",
  from: files({ under: "src/ui" }),
  target: imports({ to: files({ under: "src/db" }) }),
  message: "Use the injected client.",
} as const;

await describe("named rule coverage", async () => {
  await it("rejects an unclassified screen even with the original caller still in place", () => {
    const read = 'import "../db/read.public.ts";';
    const storage = files({ under: "src/db" });
    const screenPolicy = (roots: string[]) => {
      const screens = files({ under: roots });
      return defineProject({
        rules: [
          defineRules({
            "layout/unclassified": {
              kind: "forbid-file",
              from: files({ under: "src", except: [screens, storage] }),
              message: "Move the screen into src/ui or declare its root in screens.",
            },
            "ui/no-storage": { ...base, from: screens, target: imports({ to: storage }) },
          }),
        ],
      });
    };
    using app = makeProject({
      [ui]: "export const show = (client: Client) => client.list();",
      [other]: read,
      [db]: "",
      "src/views/orders.test.ts": "",
      "tools/script.ts": "",
    });
    const scan = { root: app.root };
    const project = screenPolicy(["src/ui"]);
    const current = project.discover(scan);
    assert.deepEqual(current.report, project.inspect(scan));
    assert.deepEqual(current.report.issues, [
      {
        code: "restricted_file",
        ruleId: "layout/unclassified",
        file: other,
        line: 1,
        column: 1,
        message: "Move the screen into src/ui or declare its root in screens.",
      },
    ]);
    assert.equal(current.coverage?.[0]?.eligible, 1);
    assert.equal(current.coverage?.[0]?.findings, 1);
    assert.equal(current.coverage?.[0]?.excluded, 2);
    assert.deepEqual(current.baseline.entries, [
      { code: "restricted_file", ruleId: "layout/unclassified", file: other },
    ]);
    assert.deepEqual(project.inspect({ ...scan, scope: [ui] }).issues, []);
    assert.deepEqual(project.inspect({ ...scan, scope: [other] }).issues, current.report.issues);
    const extended = screenPolicy(["src/ui", "src/views"]);
    assert.equal(extended.inspect(scan).issues[0]?.code, "restricted_import");
    app.write(other, "");
    assert.deepEqual(project.inspect(scan).issues, current.report.issues);
    assert.deepEqual(extended.inspect(scan).issues, []);
  });

  await it("reports missing local destinations separately from callers, including nested alternatives", () => {
    const renamed = "src/db/new.public.ts";
    const test = "src/db/read.test.ts";
    using app = makeProject({ [ui]: 'import "../db/new.public.ts";', [renamed]: "", [test]: "" });
    const project = defineProject({
      rules: [
        defineRules({
          exact: { ...base, target: imports({ to: db }) },
          nested: {
            ...base,
            kind: "forbid-reachable-import",
            traversal: "runtime",
            target: imports({
              anyOf: [{ to: test }, imports({ to: files({ only: [db, test] }) }), { to: db }],
              except: [{ to: other }],
            }),
          },
          ambiguous: { ...base, target: imports({ targetPath: { only: [other] } }) },
          except: {
            ...base,
            target: imports({ to: renamed, except: [{ to: db }, { to: renamed }] }),
          },
        }),
      ],
    });
    const options = { root: app.root };
    const discovery = project.discover(options);
    assert.deepEqual(discovery.report, project.inspect(options));
    assert.deepEqual(discovery.report.issues, []);
    assert.deepEqual(
      discovery.coverage?.map((row) => row.missingTargets),
      [[db], [db], undefined, undefined],
    );
    assert.ok(discovery.coverage?.every((row) => row.eligible === 1 && !row.missing));
    app.write(db, "");
    assert.ok(project.discover(options).coverage?.every((row) => !row.missingTargets));
    app.write(ui, 'import "../db/read.public.ts";');
    assert.equal(project.inspect(options).issues[0]?.code, "restricted_import");
  });

  await it("identifies a custom exception only when it was actually observed", () => {
    const untouched = "src/ui/empty.ts";
    using app = makeProject({ [ui]: 'import "../db/read.public.ts";', [db]: "", [untouched]: "" });
    const calls: string[] = [];
    const from = files({
      under: "src/ui",
      except: [
        (source) => {
          calls.push(source.file);
          return source.file === ui;
        },
      ],
    });
    const project = defineProject({ rules: [defineRules({ example: { ...base, from } })] });
    const options = { root: app.root };
    const strict = project.inspect(options);
    const expected = calls.splice(0);
    const discovery = project.discover(options);
    assert.deepEqual(discovery.report, strict);
    assert.deepEqual(calls, expected);
    const [row] = discovery.coverage ?? [];
    assert.equal(row?.excluded, 1);
    assert.equal(row?.unknown, 1);
    assert.equal(row?.eligible, 0);
  });

  await it("distinguishes no traffic, empty scopes, exceptions and moved callers without changing strict findings", () => {
    using app = makeProject({ [ui]: "", [db]: "", "src/ui/other.test.ts": "" });
    const group = defineRules({
      active: base,
      typo: { ...base, from: files({ under: "src/uis" }) },
      missing: { ...base, from: files({ only: [other] }) },
      excluded: { ...base, from: files({ under: "src/ui", except: [{ basename: "orders.ts" }] }) },
      disjoint: { ...base, from: files({ under: "src/ui", only: [db] }) },
    });
    const project = defineProject({ rules: [group] });
    assert.throws(
      () => project.inspect({ root: app.root, scope: ["src/ui/other.test.ts"] }),
      /Only test files matched/,
    );
    const discovery = project.discover({ root: app.root });
    assert.deepEqual(discovery.report, project.inspect({ root: app.root }));
    assert.deepEqual(discovery.report.issues, []);
    const rows = discovery.coverage;
    assert.deepEqual(
      rows?.map((row) => [row.ruleId, row.eligible, row.excluded, row.unknown, row.findings]),
      [
        ["active", 1, 0, 0, 0],
        ["typo", 0, 0, 0, 0],
        ["missing", 0, 0, 0, 0],
        ["excluded", 0, 1, 0, 0],
        ["disjoint", 0, 0, 0, 0],
      ],
    );
    assert.deepEqual(rows?.[2]?.missing, [other]);
    assert.deepEqual(rows?.[0]?.criteria, {
      from: { under: "src/ui" },
      target: { to: { under: "src/db" } },
    });
    assert.equal(rows?.[0]?.message, base.message);
    assert.ok(rows?.every((row) => row.origin === "project" && !row.selected));
    app.write(other, "");
    assert.equal(project.discover({ root: app.root }).coverage?.[2]?.eligible, 1);
  });

  await it("records actual decisions and never invokes extra callbacks for an explanation", () => {
    using app = makeProject({ [ui]: 'import "../db/read.public.ts";', [db]: "" });
    const calls: string[] = [];
    const dynamic: Rule = {
      ...base,
      from: (source) => {
        calls.push("from");
        return source.file === ui;
      },
      target: imports({
        except: [
          (context) => {
            calls.push("except");
            return context.from.file === ui;
          },
        ],
      }),
      message: () => {
        throw new Error("No advice for an exempt import.");
      },
    };
    const project = defineProject({
      rules: () => {
        calls.push("factory");
        return [
          defineRules({
            first: dynamic,
            second: base,
            later: {
              ...base,
              from: () => {
                throw new Error("shadowed");
              },
            },
          }),
        ];
      },
    });
    const strict = project.inspect({ root: app.root });
    const expected = calls.splice(0);
    const discovery = project.discover({ root: app.root });
    assert.deepEqual(calls, expected);
    assert.deepEqual(discovery.report, strict);
    const [first, second, later] = discovery.coverage ?? [];
    assert.equal(first?.message, null);
    assert.equal(first?.eligible, 1);
    assert.equal(first?.unknown, 1);
    assert.equal(first?.exceptedImports, 1);
    assert.deepEqual(first?.criteria, {
      from: { custom: true },
      target: { except: [{ custom: true }] },
    });
    assert.equal(second?.findings, 1);
    assert.equal(later?.unknown, 2);
    assert.ok(!JSON.stringify(discovery.coverage).includes("throw new Error"));
  });

  await it("leaves unvisited nested exceptions opaque even when a directory is eligible", () => {
    using app = makeProject({ [ui]: "", [db]: "" });
    const from = files({
      under: "src/ui",
      except: [
        () => {
          throw new Error("Unvisited");
        },
      ],
    });
    const project = defineProject({ rules: [defineRules({ example: { ...base, from } })] });
    const [row] = project.discover({ root: app.root }).coverage ?? [];
    assert.equal(row?.unknown, 1);
    assert.equal(row?.eligible, 0);
    assert.deepEqual(row?.criteria.from, { under: "src/ui", except: [{ custom: true }] });
  });

  await it("rebinds marker scopes from the full implementation inventory on each scan", () => {
    const root = "src/features";
    const owner = `${root}/orders`;
    using app = makeProject({ [`${owner}/logic.ts`]: "", [`${root}/cart/logic.ts`]: "" });
    const project = defineProject({ presets: [workflows({ under: root })] });
    const read = () =>
      project
        .discover({ root: app.root })
        .coverage?.find((row) => row.ruleId === "workflow/timers");
    assert.equal(read()?.eligible, 0);
    app.write(`${owner}/workflow.public.ts`, "");
    const marked = read();
    assert.equal(marked?.origin, "preset");
    assert.equal(marked?.eligible, 2);
    assert.deepEqual(marked?.markedOwners, [owner]);
  });
});
