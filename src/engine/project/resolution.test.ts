import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { makeProject, makeWorkspace } from "../../../test/project/fixture.ts";

const conditionsConfig = (conditions: string[]) =>
  JSON.stringify({ compilerOptions: { module: "NodeNext", customConditions: conditions } });

const labelsManifest = (extra: boolean) =>
  JSON.stringify({
    name: "@studio/labels",
    exports: {
      ".": {
        types: "./src/labels/contract.ts",
        import: "./src/labels/draft.test.ts",
        require: "./src/labels/keys.ts",
      },
      ...(extra && { "./extra": "./src/labels/api.ts" }),
    },
  });

await describe("workspace conditions", async () => {
  await it("honors pnpm workspace globs, exclusions and explicit checkout overrides", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "pnpm-workspace.yaml": "packages:\n  - '!apps/editor'\n  - 'apps/*'\n  - 'packages/*'\n",
    });
    const file = "apps/editor/src/font/use.ts";
    const input = { treatRootAsPackage: false };
    const initial = project.scan(input);
    assert.equal(initial.sources.get(file)?.workspace, null);
    assert.equal(initial.imports({ from: file })[0]?.resolution, "package_export");
    const explicit = project.scan({ ...input, workspaces: ["apps/*"] });
    assert.equal(explicit.sources.get(file)?.workspace, "apps/editor");
    assert.equal(explicit.imports({ from: file })[0]?.resolution, "external");
    project.write("pnpm-workspace.yaml", "packages: [packages/*, apps/*]\n");
    project.write("package.json", '{"private":true}');
    const pnpm = project.scan({ ...input, files: [...initial.files] });
    assert.equal(pnpm.sources.get(file)?.workspace, "apps/editor");
    assert.equal(pnpm.imports({ from: file })[0]?.target, "packages/labels/src/labels/api.ts");
    project.write("pnpm-workspace.yaml", "packages: 3\n");
    assert.throws(() => project.scan(input), /pnpm-workspace\.yaml.*packages/);
    assert.equal(project.scan({ ...input, workspaces: [] }).sources.get(file)?.workspace, null);
  });

  await it("keeps an export specific to each config and reads changed conditions on the next scan", () => {
    const preview = "apps/preview/tsconfig.json";
    using project = makeProject({
      ...makeWorkspace(),
      "apps/editor/tsconfig.json": conditionsConfig([]),
      "apps/preview/package.json": JSON.stringify({ name: "preview", type: "module" }),
      [preview]: conditionsConfig(["preview"]),
      "apps/preview/src/font/use.ts": 'import "@studio/labels";',
      "packages/labels/package.json": JSON.stringify({
        name: "@studio/labels",
        exports: { ".": { preview: "./src/labels/draft.test.ts", default: "./src/labels/api.ts" } },
      }),
      "packages/labels/src/labels/draft.test.ts": "",
    });

    const initial = project.scan();
    assert.deepEqual(
      initial.imports().map(({ target }) => target),
      ["packages/labels/src/labels/api.ts", "packages/labels/src/labels/draft.test.ts"],
    );

    project.write(preview, conditionsConfig([]));
    assert.equal(project.scan().imports()[1]?.target, "packages/labels/src/labels/api.ts");
    project.write(preview, conditionsConfig(["preview"]));
    assert.deepEqual(project.scan().imports(), initial.imports());
  });

  await it("should preserve the importer's Bundler conditions with and without a workspace link", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "apps/editor/tsconfig.json": JSON.stringify({
        compilerOptions: { module: "ESNext", moduleResolution: "bundler" },
      }),
      "packages/labels/package.json": JSON.stringify({
        name: "@studio/labels",
        exports: { ".": { node: "./src/labels/keys.ts", import: "./src/labels/api.ts" } },
      }),
      "node_modules/@studio/.keep": "",
    });

    const unlinked = project.scan();
    symlinkSync(
      join(project.root, "packages/labels"),
      join(project.root, "node_modules/@studio/labels"),
      "junction",
    );
    const linked = project.scan();

    for (const result of [unlinked, linked]) {
      assert.equal(result.imports()[0]?.resolution, "package_export");
      assert.equal(result.imports()[0]?.target, "packages/labels/src/labels/api.ts");
    }
  });

  await it("should resolve declarations and executed code independently across workspace links", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "apps/editor/src/font/use.ts": [
        'import type { Title } from "@studio/labels";',
        'import { title } from "@studio/labels";',
        'const { key } = require("@studio/labels");',
      ].join("\n"),
      "packages/labels/package.json": JSON.stringify({
        name: "@studio/labels",
        exports: {
          ".": {
            types: "./src/labels/contract.ts",
            import: "./src/labels/fake.test.ts",
            require: "./src/labels/keys.ts",
          },
        },
      }),
      "packages/labels/src/labels/contract.ts": "export type Title = string;",
      "packages/labels/src/labels/fake.test.ts": "export const title = 'test';",
      "node_modules/@studio/.keep": "",
    });

    const unlinked = project.scan();
    symlinkSync(
      join(project.root, "packages/labels"),
      join(project.root, "node_modules/@studio/labels"),
      "junction",
    );
    const linked = project.scan();

    for (const result of [unlinked, linked]) {
      assert.deepEqual(
        result.imports().map((edge) => edge.kind),
        ["import", "import", "require"],
      );

      assert.deepEqual(
        result.imports().map(({ target }) => target),
        [
          "packages/labels/src/labels/contract.ts",
          "packages/labels/src/labels/fake.test.ts",
          "packages/labels/src/labels/keys.ts",
        ],
      );
    }
  });

  for (const moduleResolution of ["NodeNext", "Bundler"]) {
    await it(`does not load a types-only export through a workspace link under ${moduleResolution}`, () => {
      const module = moduleResolution === "Bundler" ? "ESNext" : "NodeNext";
      const types = "./src/labels/api.ts";
      const runtime = "./src/labels/keys.ts";
      using project = makeProject({
        ...makeWorkspace(),
        "apps/editor/tsconfig.json": JSON.stringify({
          compilerOptions: { module, moduleResolution },
        }),
        "packages/labels/src/labels/api.ts": "export type Title = string;",
        "packages/labels/package.json": JSON.stringify({
          name: "@studio/labels",
          exports: {
            ".": { types },
            "./import": { types, import: runtime },
            "./require": { types, require: runtime },
          },
        }),
        "apps/editor/src/font/use.ts": [
          'import type { Title } from "@studio/labels";',
          'import "@studio/labels";',
          'require("@studio/labels");',
          'import "@studio/labels/import";',
          'require("@studio/labels/import");',
          'import "@studio/labels/require";',
          'require("@studio/labels/require");',
        ].join("\n"),
        "node_modules/@studio/.keep": "",
      });

      const unlinked = project.scan();
      symlinkSync(
        join(project.root, "packages/labels"),
        join(project.root, "node_modules/@studio/labels"),
        "junction",
      );
      const linked = project.scan();

      for (const result of [unlinked, linked]) {
        assert.deepEqual(
          result.imports().map(({ phase, resolution }) => [phase, resolution]),
          [
            ["type", "package_export"],
            ["runtime", "undeclared"],
            ["runtime", "undeclared"],
            ["runtime", "package_export"],
            ["runtime", "undeclared"],
            ["runtime", "undeclared"],
            ["runtime", "package_export"],
          ],
        );
        assert.equal(result.imports()[0]?.target, "packages/labels/src/labels/api.ts");
        assert.equal(result.imports()[3]?.target, "packages/labels/src/labels/keys.ts");
        assert.equal(result.imports()[6]?.target, "packages/labels/src/labels/keys.ts");
      }

      assert.equal(unlinked.imports()[1]?.target, null);
      assert.equal(linked.imports()[1]?.target, "packages/labels/src/labels/api.ts");
    });
  }

  await it("should retain explicit type-only package imports and fail on hidden runtime paths", () => {
    using project = makeProject({
      "package.json": JSON.stringify({
        type: "module",
        imports: {
          "#keys": {
            import: { "types@>=5.0": "./src/vault/contract.ts", default: "./src/vault/key.ts" },
          },
          "#types": { types: "./src/vault/contract.ts" },
        },
      }),
      "src/vault/contract.ts": "export interface Key {}",
      "src/vault/key.ts": "export const secret = 'fixture';",
      "src/box/open.ts": 'import type { Key } from "#keys";\nimport "#keys";\nimport "#types";',
    });

    const dependencies = project.scan().imports();

    assert.equal(dependencies[0]?.target, "src/vault/contract.ts");
    assert.equal(dependencies[1]?.target, "src/vault/key.ts");
    assert.equal(dependencies[2]?.resolution, "missing");
  });

  await it("treats a dependency linked from another checkout like an installed package", () => {
    using dependency = makeProject({
      "package.json": JSON.stringify({
        name: "kit",
        exports: { "./plugin": { types: "./plugin.d.ts", import: "./plugin.js" } },
      }),
      "plugin.d.ts": "export interface Rule {} export declare const name: string;",
      "plugin.js": "export const name = 'kit';",
    });
    using project = makeProject({
      "package.json": '{"type":"module"}',
      "node_modules/.keep": "",
      "src/use.ts": 'import { name, type Rule } from "kit/plugin";',
    });
    symlinkSync(dependency.root, join(project.root, "node_modules/kit"), "junction");

    const edges = project.scan().imports();
    assert.deepEqual(
      edges.map(({ phase, resolution, target }) => [phase, resolution, target]),
      [["runtime", "external", null]],
    );
  });

  await it("keeps local package sources and relative links across the root visible", () => {
    using sibling = makeProject({ "outside.ts": "export const key = 1;" });
    using project = makeProject({
      "node_modules/.keep": "",
      "src/use.ts": 'import "local";\nimport "../sibling/outside.js";',
      "src/local/package.json": '{"name":"local","main":"index.ts"}',
      "src/local/index.ts": "export const title = 'local';",
    });
    symlinkSync(
      join(project.root, "src/local"),
      join(project.root, "node_modules/local"),
      "junction",
    );
    symlinkSync(sibling.root, join(project.root, "sibling"), "junction");

    const edges = project.scan().imports();
    assert.equal(edges[0]?.resolution, "source");
    assert.equal(edges[0]?.target, "src/local/index.ts");
    assert.equal(edges[1]?.resolution, "outside");

    const limited = project.scan({ files: ["src/use.ts"] });
    assert.equal(limited.imports()[0]?.resolution, "outside");
  });

  await it("exposes the root package identity according to the project configuration", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "package.json": JSON.stringify({
        name: "@studio/root",
        workspaces: ["apps/*", "packages/*"],
      }),
      "apps/editor/src/use-root.ts": 'import "@studio/root";',
      "packages/labels/src/labels/title.public.ts": "export const title = 'test';",
      "src/title.public.ts": "export const fallback = '';",
      "src/home/load.ts": 'import "../../packages/labels/src/labels/title.public.js";',
      "apps/editor/src/font/other.ts": 'import "../../../../src/title.public.js";',
    });

    const file = "src/home/load.ts";
    const snapshot = project.scan();
    assert.equal(snapshot.sources.get(file)?.workspace, "");
    assert.equal(snapshot.sources.get("apps/editor/src/font/other.ts")?.workspace, "apps/editor");
    const monorepo = project.scan({ treatRootAsPackage: false });
    assert.equal(monorepo.sources.get(file)?.workspace, null);
    assert.ok(monorepo.selected.has(file));
    assert.equal(monorepo.sources.get("apps/editor/src/font/other.ts")?.workspace, "apps/editor");
    assert.deepEqual(monorepo.selected, snapshot.selected);
    const query = { from: "apps/editor/src/use-root.ts" };
    assert.equal(snapshot.imports(query)[0]?.resolution, "undeclared");
    assert.equal(monorepo.imports(query)[0]?.resolution, "external");
  });
});

await describe("mixed imports", async () => {
  await it("preserves order, conditions and missing subpaths across import batches", () => {
    const path = "packages/labels/package.json";
    const repeats = Array.from({ length: 255 }, () => 'import "./palette.js";');
    using project = makeProject({
      ...makeWorkspace(),
      [path]: labelsManifest(false),
      "packages/labels/src/labels/contract.ts": "export type Title = string;",
      "packages/labels/src/labels/draft.test.ts": "export const title = 'draft';",
      "apps/editor/src/font/palette.ts": "",
      "apps/editor/src/font/use.ts": [
        ...repeats,
        'import { type Title, title } from "@studio/labels";',
        'require("@studio/labels");',
        'import "@studio/labels/extra";',
        'import "@studio/labels/extra";',
      ].join("\n"),
    });

    const dependencies = project.scan().imports();
    assert.deepEqual(
      dependencies.slice(0, repeats.length).map(({ line, target }) => [line, target]),
      repeats.map((_, index) => [index + 1, "apps/editor/src/font/palette.ts"]),
    );
    assert.deepEqual(
      dependencies.slice(repeats.length).map(({ line, phase, target }) => [line, phase, target]),
      [
        [256, "runtime", "packages/labels/src/labels/draft.test.ts"],
        [256, "type", "packages/labels/src/labels/contract.ts"],
        [257, "runtime", "packages/labels/src/labels/keys.ts"],
        [258, "runtime", null],
        [259, "runtime", null],
      ],
    );
    assert.deepEqual(dependencies[255]?.selections, [{ name: "title", phase: "runtime" }]);
    assert.deepEqual(dependencies[256]?.selections, [{ name: "Title", phase: "type" }]);
    assert.deepEqual(
      dependencies.slice(-2).map((edge) => edge.resolution),
      ["undeclared", "undeclared"],
    );

    project.write(path, labelsManifest(true));
    const updated = project.scan();

    assert.deepEqual(
      updated
        .imports()
        .slice(-2)
        .map(({ target }) => target),
      ["packages/labels/src/labels/api.ts", "packages/labels/src/labels/api.ts"],
    );
  });

  await it("should check both destinations when inline type members and values resolve to different files", () => {
    using project = makeProject({
      "package.json": JSON.stringify({
        type: "module",
        imports: { "#fees": { types: "./src/fees/row.ts", import: "./src/fees/contract.ts" } },
      }),
      "src/fees/row.ts": "export interface Fee {}",
      "src/fees/contract.ts": "export const rate = 1;",
      "src/orders/use.ts": [
        'import { type Fee } from "#fees";',
        'import { type Fee as Item, rate } from "#fees";',
        'export { type Fee as Price, rate as defaultRate } from "#fees";',
        'import { rate as base } from "#fees";',
      ].join("\n"),
    });

    const dependencies = project.scan().imports();

    assert.deepEqual(
      dependencies.filter((edge) => edge.phase === "runtime").map((edge) => edge.selections),
      [
        [],
        [{ phase: "runtime", name: "rate" }],
        [{ phase: "runtime", name: "rate" }],
        [{ phase: "runtime", name: "rate" }],
      ],
    );
    assert.equal(
      dependencies.filter((edge) => edge.phase === "type" && edge.target === "src/fees/row.ts")
        .length,
      3,
    );
  });

  await it("keeps both targets and the identity of non-analyzed files", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "apps/editor/src/font/use.ts": 'import { type Title, title } from "@studio/labels";',
      "packages/labels/package.json": JSON.stringify({
        name: "@studio/labels",
        exports: { ".": { types: "./src/labels/fixture.test.ts", import: "./src/labels/api.ts" } },
      }),
      "packages/labels/src/labels/fixture.test.ts": "export type Title = string;",
    });

    const snapshot = project.scan({ analyze: ["!**/*.test.ts"] });
    const fixture = "packages/labels/src/labels/fixture.test.ts";
    assert.equal(snapshot.imports({ phase: "type", member: "Title" })[0]?.target, fixture);
    assert.equal(
      snapshot.imports({ phase: "runtime", member: "title" })[0]?.target,
      "packages/labels/src/labels/api.ts",
    );
    assert.ok(!snapshot.files.has(fixture));
    assert.equal(snapshot.sources.get(fixture)?.analyzed, false);
  });
});

await describe("nested package scopes", async () => {
  await it("should respect each source file's nearest import map without creating undeclared workspaces", () => {
    const files = {
      "package.json": JSON.stringify({
        type: "module",
        imports: { "#rules": "./src/billing/contract.ts" },
      }),
      "src/package.json": JSON.stringify({
        type: "module",
        imports: { "#rules": { types: "./billing/contract.ts", import: "./billing/calculate.ts" } },
      }),
      "src/billing/contract.ts": "export interface Rate {}",
      "src/billing/calculate.ts": "export const rate = 1;",
      "src/cart/apply.ts": 'import type { Rate } from "#rules";\nimport "#rules";',
    };
    using project = makeProject(files);

    for (const result of [project.scan(), project.scan({ files: Object.keys(files) })]) {
      assert.equal(result.imports()[0]?.target, "src/billing/contract.ts");

      assert.equal(result.imports()[1]?.target, "src/billing/calculate.ts");
      assert.ok([...result.sources.values()].every(({ workspace }) => workspace === ""));
    }
  });
});

await describe("workspace aliases", async () => {
  await it("should reject a local alias that substitutes the type entry for the runtime export", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "apps/editor/tsconfig.json": JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          paths: { "@studio/labels": ["../../packages/labels/src/labels/local.ts"] },
        },
      }),
      "packages/labels/package.json": JSON.stringify({
        name: "@studio/labels",
        exports: { ".": { types: "./src/labels/local.ts", import: "./src/labels/api.ts" } },
      }),
      "apps/editor/src/font/use.ts":
        'import type { Title } from "@studio/labels";\nimport "@studio/labels";',
    });

    const dependencies = project.scan().imports();
    assert.deepEqual(
      dependencies.map((edge) => edge.resolution),
      ["package_export", "undeclared"],
    );
    assert.equal(dependencies[1]?.target, "packages/labels/src/labels/local.ts");
  });
});
