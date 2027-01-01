import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { makeProject, makeWorkspace } from "../../test/project/fixture.ts";
import { defineProject, defineRules, files, imports } from "../index.ts";
import { testLayout } from "../testing.ts";

const app = "src/ui/orders.ts";
const manifest = JSON.stringify({
  type: "module",
  imports: {
    "#db": "pg",
    "#state": "state",
    "#types": "ghost",
    "#client": "pg/client",
    "#split": { types: "state", import: "pg", require: "state" },
    "#local-types": { types: "./src/ui/types.ts", import: "pg" },
  },
});
function installed(directory: string, name = directory) {
  const root = `node_modules/${directory}`;
  return {
    [`${root}/package.json`]: JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      exports: { ".": { import: "./db.mjs", require: "./db.cjs" }, "./client": "./client.js" },
    }),
    [`${root}/db.mjs`]: "export const id=1;",
    [`${root}/db.cjs`]: "exports.id=1;",
    [`${root}/client.js`]: "export const id=2;",
  };
}
function types(name: string) {
  return {
    [`node_modules/@types/${name}/package.json`]: JSON.stringify({
      name: `@types/${name}`,
      version: "1.0.0",
      types: "index.d.ts",
    }),
    [`node_modules/@types/${name}/index.d.ts`]: "export declare const id:number;",
  };
}
const packages = {
  "package.json": manifest,
  ...installed("pg"),
  ...installed("pg-old"),
  ...installed("state"),
  ...installed("sql", "pg"),
  ...types("pg"),
  ...types("ghost"),
};
function forbid(target: ReturnType<typeof imports>) {
  return defineProject({
    rules: [
      defineRules({
        "ui/no-driver": {
          kind: "forbid-import",
          from: files({ under: "src/ui" }),
          target,
          message: "Inject storage.",
        },
      }),
    ],
  });
}

testLayout(defineProject({}), {
  name: "the installed alias resolves under the caller's nearest config",
  files: {
    ...packages,
    [app]: 'import "#db";',
    "src/ui/tsconfig.json": '{"compilerOptions":{"module":"nodenext"}}',
  },
  expect: { [app]: { owner: "src/ui" } },
  imports: [
    {
      file: app,
      specifier: "#db",
      phase: "runtime",
      resolution: "external",
      target: null,
      tsconfig: "src/ui/tsconfig.json",
      external: { status: "resolved", package: "pg", declarationPackage: "@types/pg" },
    },
  ],
});

await describe("resolved package identity", async () => {
  await it("keeps textual names stable while following verified import maps, npm aliases and subpaths", () => {
    using fixture = makeProject({
      ...packages,
      [app]: [
        'import "#db";',
        'import "pg";',
        'import "#client";',
        'import "sql";',
        'import "pg-old";',
        'import "#types";',
        'import "no-library";',
        'import "node:fs";',
        'import "#state";',
      ].join("\n"),
    });
    const options = { root: fixture.root };
    const written = forbid(imports({ packages: ["pg"] })).inspect(options);
    assert.deepEqual(
      written.issues.map((i) => i.line),
      [2],
    );
    const proof = forbid(imports({ resolvedPackages: ["pg"] })).inspect(options);
    assert.deepEqual(
      proof.issues.map((i) => i.line),
      [1, 2, 3, 4],
    );
    assert.deepEqual(
      proof.dependencies.map((d) => [d.specifier, d.external?.status, d.external?.package]),
      [
        ["#db", "resolved", "pg"],
        ["pg", "resolved", "pg"],
        ["#client", "resolved", "pg"],
        ["sql", "resolved", "pg"],
        ["pg-old", "resolved", "pg-old"],
        ["#types", "declaration", undefined],
        ["no-library", "unresolved", undefined],
        ["node:fs", "builtin", undefined],
        ["#state", "resolved", "state"],
      ],
    );
    assert.equal(proof.dependencies[0]?.external?.declarationPackage, "@types/pg");
    assert.equal(proof.dependencies[5]?.external?.declarationPackage, "@types/ghost");
    assert.equal(proof.dependencies[2]?.external?.subpath, "client.js");
    assert.ok(Object.isFrozen(proof.dependencies[0]?.external));
    assert.deepEqual(proof.dependencies, written.dependencies);
    assert.throws(() => imports({ resolvedPackages: ["pg/lib"] }), /package name/);
  });
  await it("deduplicates equivalent package aliases and keeps different entries and their specifiers", () => {
    const service = "src/service/read.public.ts";
    using fixture = makeProject({
      ...packages,
      [app]: 'import "../service/read.public.ts";',
      [service]: 'import "#db"; import "sql"; import "#client"; import "pg"; import "pg-old";',
    });
    const project = defineProject({
      rules: [
        defineRules({
          "ui/no-driver": {
            kind: "forbid-reachable-import",
            from: files({ under: "src/ui" }),
            target: imports({ resolvedPackages: ["pg"] }),
            traversal: "runtime",
            message: "Use IPC.",
          },
        }),
      ],
    });
    const read = () => project.discover({ root: fixture.root });
    const { report, baseline } = read();
    assert.deepEqual(
      report.issues.map((i) => i.route),
      [
        [app, service, "pg/client.js"],
        [app, service, "pg/db.mjs"],
      ],
    );
    const edge = report.issues.at(-1);
    assert.ok(edge?.code === "restricted_path");
    assert.equal(edge.steps.at(-1)?.specifier, "#db");
    assert.equal(edge.steps.at(-1)?.external?.package, "pg");
    fixture.write(service, 'import "pg"; import "pg/client";');
    assert.deepEqual(read().baseline, baseline);
  });

  await it("separates nested installs sharing declarations and refreshes missing packages on the next scan", () => {
    const root = "src/ui";
    const first = `${root}/one/read.ts`;
    const second = `${root}/two/read.ts`;
    const third = `${root}/three/read.ts`;
    using fixture = makeProject({
      "package.json": manifest,
      ...types("sql"),
      [first]: 'import "sql";',
      [second]: 'import "sql";',
      [third]: 'import "sql";',
    });
    const install = (folder: string, name: string) => {
      for (const [file, contents] of Object.entries(installed("sql", name)))
        fixture.write(`${root}/${folder}/${file}`, contents);
    };
    install("one", "pg");
    install("two", "state");
    const project = forbid(imports({ resolvedPackages: ["pg"] }));
    const read = () => project.inspect({ root: fixture.root });
    const before = read();
    assert.deepEqual(
      before.issues.map((issue) => issue.file),
      [first],
    );
    assert.deepEqual(
      before.dependencies.map((edge) => [
        edge.file,
        edge.external?.package,
        edge.external?.declarationPackage,
      ]),
      [
        [first, "pg", "@types/sql"],
        [third, undefined, "@types/sql"],
        [second, "state", "@types/sql"],
      ],
    );
    install("one", "state");
    install("three", "pg");
    assert.deepEqual(
      read().issues.map((issue) => issue.file),
      [third],
    );
  });

  await it("uses the importer's own runtime condition and keeps type-only targets distinct", () => {
    using fixture = makeProject({
      ...packages,
      [app]: [
        'import "#split";',
        'import type {id} from "#split";',
        'require("#split");',
        'require("#db");',
      ].join("\n"),
    });
    const report = forbid(imports({ resolvedPackages: ["pg"] })).inspect({ root: fixture.root });
    assert.deepEqual(
      report.issues.map((i) => i.line),
      [1, 4],
    );
    assert.deepEqual(
      report.dependencies.map((d) => [d.phase, d.external?.package, d.external?.subpath]),
      [
        ["runtime", "pg", "db.mjs"],
        ["type", "state", "db.mjs"],
        ["runtime", "state", "db.cjs"],
        ["runtime", "pg", "db.cjs"],
      ],
    );
  });
  await it("keeps inline type selections with the actual package across conditional imports and re-exports", () => {
    using fixture = makeProject({
      ...packages,
      [app]: [
        'import {type id} from "#split";',
        'export {type id as Row, id as value} from "#split";',
        'import {type id as Pg} from "#db";',
        'import {type Row as Local} from "#local-types";',
      ].join("\n"),
      "src/ui/types.ts": "export interface Row {}",
    });
    const root = fixture.root;
    const state = imports({ resolvedPackages: ["state"] });
    const written = forbid(imports({ specifier: "#split" })).discover({ root });
    assert.deepEqual(
      written.report.issues.map((issue) => issue.line),
      [1, 2],
    );
    assert.equal(written.baseline.entries.length, 2);
    const typed = forbid(state).inspect({ root });
    assert.deepEqual(
      typed.issues.map((issue) => issue.line),
      [1, 2],
    );
    assert.deepEqual(
      typed.dependencies.map((d) => [
        d.line,
        d.phase,
        d.external?.package ?? d.target,
        d.selections.map((s) => s.phase),
      ]),
      [
        [1, "runtime", "pg", []],
        [1, "type", "state", ["type"]],
        [2, "runtime", "pg", ["runtime"]],
        [2, "type", "state", ["type"]],
        [3, "runtime", "pg", ["type"]],
        [4, "runtime", "pg", []],
        [4, "type", "src/ui/types.ts", ["type"]],
      ],
    );
    const forMode = (traversal: "runtime" | "all") =>
      defineProject({
        rules: [
          defineRules({
            "ui/no-state": {
              kind: "forbid-reachable-import",
              from: files({ only: [app] }),
              target: state,
              traversal,
              message: "Keep state in the workflow.",
            },
          }),
        ],
      }).inspect({ root }).issues;
    assert.deepEqual(forMode("runtime"), []);
    assert.deepEqual(
      forMode("all").map((issue) => issue.target),
      ["state/db.mjs"],
    );
  });
  await it("does not mistake workspace exports, a local alias or unknown bare names for an installed driver", () => {
    using fixture = makeProject({
      ...makeWorkspace(),
      [app]: 'import "~db";',
      "src/database/client.public.ts": "export const id=1;",
      "tsconfig.json": JSON.stringify({ files: [], references: [{ path: "./tsconfig.app.json" }] }),
      "tsconfig.app.json": JSON.stringify({
        compilerOptions: { paths: { "~db": ["./src/database/client.public.ts"] } },
      }),
    });
    const check = () =>
      forbid(imports({ resolvedPackages: ["@studio/labels", "pg"] })).inspect({
        root: fixture.root,
      });
    const first = check();
    const local = first.dependencies.find((d) => d.file === app);
    assert.equal(local?.tsconfig, "tsconfig.json");
    assert.equal(local?.external?.status, "unresolved");
    assert.ok(first.dependencies.some((d) => d.resolution === "package_export" && !d.external));
    fixture.write("tsconfig.json", JSON.stringify({ extends: "./tsconfig.app.json" }));
    const { dependencies, issues } = check();
    const resolved = dependencies.find((d) => d.file === app);
    assert.equal(resolved?.target, "src/database/client.public.ts");
    assert.equal(resolved?.external, undefined);
    assert.deepEqual(issues, []);
  });
});
