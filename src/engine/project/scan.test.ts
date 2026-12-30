import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { makeProject, makeWorkspace } from "../../../test/project/fixture.ts";

const peerConfig = (file: string) =>
  JSON.stringify({ compilerOptions: { paths: { peer: [file] } } });

const folderConfig = (folder: string) =>
  JSON.stringify({
    compilerOptions: { paths: { peer: [`./${folder}/value.ts`] } },
    include: [folder],
  });
const solution = (...paths: string[]) =>
  JSON.stringify({ files: [], references: paths.map((path) => ({ path })) });

await describe("TypeScript project adapter", async () => {
  await it("uses the config owning each source through nested references, independent of order", () => {
    using project = makeProject({
      "tsconfig.json": solution("./shared", "./web.json"),
      "shared/tsconfig.json": solution("../web.json", "../api.json"),
      "api.json": folderConfig("api"),
      "web.json": folderConfig("web"),
      "api/use.ts": 'import "peer";',
      "api/value.ts": "export {};",
      "web/use.ts": 'import "peer";',
      "web/value.ts": "export {};",
    });
    const imports = () =>
      project
        .scan()
        .imports()
        .map(({ target }) => target);
    assert.deepEqual(imports(), ["api/value.ts", "web/value.ts"]);
    project.write("test.json", folderConfig("web"));
    project.write("tsconfig.json", solution("./test.json", "./shared"));
    assert.deepEqual(imports(), ["api/value.ts", "web/value.ts"]);
    project.write("test.json", folderConfig("web").replace("web/value", "api/value"));
    assert.throws(imports, /web\/.*\.ts.*test\.json.*web\.json/);
    assert.equal(
      project.scan({ tsconfig: "web.json" }).imports({ from: "web/use.ts" })[0]?.target,
      "web/value.ts",
    );
    project.write("tsconfig.json", solution("./missing.json"));
    assert.throws(imports, /tsconfig\.json.*missing\.json/);
    project.write("tsconfig.json", solution("./tsconfig.json"));
    assert.throws(imports, /[Cc]ircular.*tsconfig\.json/);
  });

  await it("should resolve inherited path aliases for every static form including require and dynamic import", () => {
    using project = makeProject({
      "config/shared.json": JSON.stringify({
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "bundler",
          paths: { "paint/*": ["../absent/*", "../src/palette/*"] },
        },
      }),
      "tsconfig.json": '{"extends":"./config/shared.json","include":["other"]}',
      "src/palette/shade.ts": "export interface Tone {}",
      "src/palette/contract.ts": "export interface View {}",
      "src/studio/create.ts": [
        'import "paint/contract";',
        'import type { Tone } from "paint/shade";',
        'export { Tone } from "paint/shade";',
        'type Blue = import("paint/shade").Tone;',
        'const read = () => import("paint/shade");',
        'const color = require("paint/shade");',
        'const nested = () => import(("paint/shade" as const));',
        'const local = require(("paint/shade" satisfies string));',
        'import "paint/typo";',
      ].join("\n"),
    });

    const snapshot = project.scan();
    assert.deepEqual(
      snapshot.imports({ target: "src/palette/shade.ts" }).map((edge) => [edge.line, edge.kind]),
      [
        [2, "import"],
        [3, "export"],
        [4, "type"],
        [5, "dynamic"],
        [6, "require"],
        [7, "dynamic"],
        [8, "require"],
      ],
    );
    assert.equal(snapshot.imports().at(-1)?.resolution, "missing");
  });

  await it("should distinguish ESM and CommonJS conditions within the same source", () => {
    using project = makeProject({
      "package.json": JSON.stringify({
        type: "module",
        imports: {
          "#settings": { import: "./src/prefs/contract.js", require: "./src/prefs/store.js" },
        },
      }),
      "src/prefs/contract.ts": "",
      "src/prefs/store.ts": "",
      "src/account/read.ts": 'import "#settings";\nconst snapshot = require("#settings");',
    });

    assert.deepEqual(
      project
        .scan()
        .imports()
        .map((edge) => edge.target),
      ["src/prefs/contract.ts", "src/prefs/store.ts"],
    );
  });

  await it("should inspect JavaScript, TSX, module-specific extensions and literal template strings", () => {
    using project = makeProject({
      "src/ui/widget.jsx": 'import "../feed/detail.js"; export const Card = () => <div/>;',
      "src/feed/detail.tsx": "export const Item = () => <span/>;",
      "src/ui/legacy.cts": 'import type ctx = require("../feed/flags.cjs");',
      "src/feed/flags.cts": "export type Flag = number;",
      "src/ui/load.mjs": "import(`../feed/flags.cjs`);",
      "src/ui/client.js": "const load = name => import(name);",
    });

    const snapshot = project.scan();
    assert.equal(snapshot.modules.get("src/ui/client.js")?.computed[0]?.kind, "import");
    assert.deepEqual(
      snapshot.imports().map(({ kind, target }) => [kind, target]),
      [
        ["import-equals", "src/feed/flags.cts"],
        ["dynamic", "src/feed/flags.cts"],
        ["import", "src/feed/detail.tsx"],
      ],
    );
  });

  await it("should detect cross-package deep imports, hidden exports and self-imports even without node_modules links", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "apps/editor/src/font/use.ts": [
        'import "@studio/labels";',
        'import "@studio/labels/details/keys";',
        'import "@studio/labels/local";',
        'import "../../../../packages/labels/src/labels/api.js";',
      ].join("\n"),
      "packages/labels/src/release/notes.ts": 'import "@studio/labels";',
    });

    const dependencies = project.scan().imports();
    assert.deepEqual(
      dependencies.map((edge) => edge.resolution),
      ["package_export", "package_export", "undeclared", "source", "source"],
    );

    assert.equal(dependencies[1]?.target, "packages/labels/src/labels/keys.ts");
  });

  await it("should reject a workspace paths alias that silently replaces an exported module", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "apps/editor/tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: { "@studio/labels": ["../../packages/labels/src/labels/local.ts"] },
        },
      }),
    });

    const dependency = project.scan().imports()[0];
    assert.equal(dependency?.resolution, "undeclared");
    assert.equal(dependency?.target, "packages/labels/src/labels/local.ts");
  });

  await it("keeps selected modules in path order across different tsconfigs", () => {
    using project = makeProject({
      "src/a.ts": "",
      "src/nested/tsconfig.json": "{}",
      "src/nested/b.ts": "",
      "src/z.ts": "",
      "unselected.ts": "",
    });

    const snapshot = project.scan({ scope: ["src"] });
    assert.deepEqual([...snapshot.selected], ["src/a.ts", "src/nested/b.ts", "src/z.ts"]);
    assert.deepEqual(
      snapshot.selectedModules.map(({ file }) => file),
      [...snapshot.selected],
    );
  });

  await it("should use the nearest config per file and report cycles across config boundaries", () => {
    using project = makeProject({
      "src/letters/tsconfig.json":
        '{"compilerOptions":{"paths":{"peer":["../numbers/contract.ts"]}}}',
      "src/numbers/tsconfig.json":
        '{"compilerOptions":{"paths":{"peer":["../letters/contract.ts"]}}}',
      "src/letters/contract.ts": 'import "peer";',
      "src/numbers/contract.ts": 'import "peer";',
    });

    assert.equal(project.scan().graph().cycles({ includeTypes: false }).length, 1);
  });

  await it("resolves a transitive file in its own config in either traversal order", () => {
    for (const [from, to] of [
      ["a", "b"],
      ["b", "a"],
    ] as const) {
      const caller = `src/${from}`;
      const library = `src/${to}`;
      const config = `${library}/tsconfig.json`;
      using project = makeProject({
        [`${caller}/tsconfig.json`]: peerConfig("./ok.ts"),
        [`${caller}/use.ts`]: `import "../${to}/contract.js";`,
        [`${caller}/ok.ts`]: "",
        [config]: peerConfig("./bad.test.ts"),
        [`${library}/contract.ts`]: 'import "peer";',
        [`${library}/bad.test.ts`]: "",
        [`${library}/ok.ts`]: "",
      });

      for (const scope of [[], [library]]) {
        const edges = project.scan({ scope }).imports({ from: `${library}/contract.ts` });
        assert.equal(edges[0]?.target, `${library}/bad.test.ts`);
      }

      project.write(config, peerConfig("./ok.ts"));
      assert.equal(
        project.scan().imports({ from: `${library}/contract.ts` })[0]?.target,
        `${library}/ok.ts`,
      );
    }
  });

  await it("should fail visibly for broken configurations, empty scopes, parse errors and cancellation", () => {
    using project = makeProject({});
    assert.throws(() => project.scan(), /No source files/);
    project.write("src/edit.ts", "const = ");
    assert.throws(() => project.scan(), /edit.ts:1 TS/);
    project.write("src/edit.ts", "export {};");
    assert.throws(() => project.scan({ scope: ["absent"] }), /absent/);
    assert.throws(() => project.scan({ signal: AbortSignal.abort() }), { name: "AbortError" });
    project.write("tsconfig.json", '{"extends":"./absent.json"}');
    assert.throws(() => project.scan(), /TS5083.*absent/);
  });

  await it("should canonicalize a link to a private file and reject targets outside a supplied inventory", () => {
    using project = makeProject({
      "src/albums/play.ts": 'import "./shortcut.js";',
      "src/media/store.ts": "export const source = 1;",
    });

    symlinkSync(
      join(project.root, "src/media/store.ts"),
      join(project.root, "src/albums/shortcut.ts"),
    );

    assert.equal(project.scan().imports()[0]?.target, "src/media/store.ts");
    assert.equal(
      project.scan({ files: ["src/albums/play.ts"] }).imports()[0]?.resolution,
      "outside",
    );
  });
});

await describe("source identity", async () => {
  await it("should not let an adjacent declaration hide an imported JavaScript implementation", () => {
    using project = makeProject({
      "src/order/use.ts": 'import "../pricing/adjust.js";',
      "src/pricing/adjust.js": "export const fee = 2;",
      "src/pricing/adjust.d.ts": "export declare const fee: number;",
    });

    assert.equal(project.scan().imports()[0]?.target, "src/pricing/adjust.js");
  });

  await it("should distinguish a declared workspace runtime target from its type declaration", () => {
    using project = makeProject({
      ...makeWorkspace(),
      "packages/labels/package.json": JSON.stringify({
        name: "@studio/labels",
        exports: { ".": { types: "./dist/index.d.ts", import: "./src/labels/api.ts" } },
      }),
      "packages/labels/dist/index.d.ts": "export declare const title: string;",
    });

    const dependencies = project.scan().imports();

    assert.equal(dependencies[0]?.target, "packages/labels/src/labels/api.ts");
  });

  await it("should normalize roots and protect a feature whose name resembles an output directory", () => {
    using project = makeProject({
      "src/build/plan.ts": "export function plan() {}",
      "src/page/show.ts": 'import "../build/plan.js";',
    });

    const snapshot = project.scan({ scope: ["./src/"] });
    assert.ok(snapshot.selected.has("src/build/plan.ts"));
    assert.equal(snapshot.imports()[0]?.target, "src/build/plan.ts");
  });

  await it("should accept existing non-code assets and report missing files", () => {
    using project = makeProject({
      "src/web/load.ts": 'import "./theme.css";\nimport "./absent.svg";',
      "src/web/theme.css": "body {}",
    });

    assert.deepEqual(
      project
        .scan()
        .imports()
        .map((item) => item.resolution),
      ["asset", "missing"],
    );
  });
});
