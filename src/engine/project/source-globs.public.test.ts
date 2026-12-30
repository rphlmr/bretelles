import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { oxlint } from "../../adapters/oxlint.ts";
import { defineBretelles, listGitFiles, readProject, type SourceOptions } from "../../index.ts";
import { createFixture } from "../../testing.ts";

const files = {
  "read.ts": "export {};",
  "src/view.ts": 'import "./__tests__/helper.js";',
  "src/__tests__/helper.ts": "const = ;",
  "src/panel.test.ts": "const = ;",
  "src/panel.spec.ts": "const = ;",
  "src/nested/service.ts": "export {};",
  "src/vendor/ignored.ts": "const = ;",
  "src/vendor-tools/index.ts": "export {};",
  "vendor/ignored.ts": "const = ;",
  "test/snapshots/read.ts": "const = ;",
  ".local/state.ts": "const = ;",
};

const patterns = {
  include: ["*.ts", "./src/**", "test/**", ".local/**"],
  exclude: ["**/vendor/**", "test/snapshots/**", ".local/**"],
  analyze: ["!**/__tests__/**", "!**/*.{test,spec}.ts"],
} as const;

await test("automatic inventories skip only root-level standalone configs unless requested", () => {
  const configs = ["bretelles.config.ts", "bretelles.config.mts"];
  using app = createFixture({
    from: "git",
    files: {
      ...Object.fromEntries(configs.map((file) => [file, 'import "./src/app.js";'])),
      "src/app.ts": "export {};",
      "src/bretelles.config.mts": "export {};",
    },
  });

  for (const from of ["git", "filesystem"] as const) {
    const options = { root: app.root, from };
    assert.deepEqual([...readProject(options).selected].toSorted(), [
      "src/app.ts",
      "src/bretelles.config.mts",
    ]);
    assert.deepEqual(
      readProject({ ...options, importsOnly: configs })
        .additionalImports.map((edge) => edge.file)
        .toSorted(),
      configs.toSorted(),
    );
    assert.deepEqual(
      [...readProject({ ...options, files: configs }).selected].toSorted(),
      configs.toSorted(),
    );
  }
});

await test("source discovery follows Git from the repository root and nested packages", () => {
  const projectFiles = {
    ".gitignore": "generated.ts\n",
    "app/index.ts": "export {};",
    "app/generated.ts": "export {};",
  };
  using checkout = createFixture({ files: projectFiles, from: "git" });
  const root = join(checkout.root, "app");

  assert.deepEqual([...readProject({ root: checkout.root }).selected], ["app/index.ts"]);
  assert.deepEqual([...readProject({ root }).selected], ["index.ts"]);
  assert.deepEqual([...readProject({ root, files: ["generated.ts"] }).selected], ["generated.ts"]);

  const all = ["generated.ts", "index.ts"];
  assert.deepEqual([...readProject({ root, from: "filesystem" }).selected].toSorted(), all);
  using directory = createFixture({ files: projectFiles });
  assert.deepEqual(
    [...readProject({ root: join(directory.root, "app") }).selected].toSorted(),
    all,
  );
});

await test("source globs keep import targets and exclude ignored paths across all inventories", () => {
  using fixture = createFixture({ files, from: "git" });
  const gitFiles = listGitFiles({ root: fixture.root, exclude: patterns.exclude });
  assert.ok(gitFiles.includes("src/vendor-tools/index.ts"));
  assert.ok(!gitFiles.includes("src/vendor/ignored.ts"));

  for (const inventory of [
    { from: "filesystem" as const },
    { from: "git" as const },
    { files: Object.keys(files) },
  ]) {
    const project = readProject({ root: fixture.root, ...inventory, ...patterns });
    assert.deepEqual([...project.files].toSorted(), [
      "read.ts",
      "src/nested/service.ts",
      "src/vendor-tools/index.ts",
      "src/view.ts",
    ]);
    assert.equal(project.sources.size, 7);
    assert.equal(project.sources.get("src/__tests__/helper.ts")?.analyzed, false);
    assert.equal(project.imports({ from: "src/view.ts" })[0]?.target, "src/__tests__/helper.ts");
  }
});

await test("analysis exclusions win over positive matches, including for a focused check", () => {
  using fixture = createFixture({ files });
  const options = { root: fixture.root, ...patterns, analyze: [...patterns.analyze, "src/**"] };
  const project = readProject({ ...options, scope: ["src/nested"] });
  assert.deepEqual([...project.selected], ["src/nested/service.ts"]);
  assert.equal(project.sources.get("read.ts")?.analyzed, false);
  assert.throws(
    () => readProject({ ...options, scope: ["src/panel.test.ts"] }),
    /No source files matched/,
  );
  const target = readProject({ ...options, scope: ["src/panel.test.ts"], allowTargetScope: true });
  assert.equal(target.selected.size, 0);
  assert.equal(target.modules.size, 0);
  const excluded = readProject({ ...options, scope: ["src/vendor"], allowTargetScope: true });
  assert.equal(excluded.selected.size, 0);
  assert.equal(excluded.modules.size, 0);
  const mixed = readProject({
    ...options,
    scope: ["src/vendor", "src/view.ts"],
    allowTargetScope: true,
  });
  assert.deepEqual([...mixed.selected], ["src/view.ts"]);
  assert.ok(mixed.modules.has("src/nested/service.ts"));
  assert.throws(
    () => readProject({ ...options, scope: ["src/vendor"] }),
    /No source files matched/,
  );
  assert.throws(
    () => readProject({ ...options, scope: ["src/missing"], allowTargetScope: true }),
    /No source files matched/,
  );
});

await test("source filters reject callbacks and invalid paths before checking a project", () => {
  for (const [field, value] of [
    ["from", "other"],
    ["treatRootAsPackage", "false"],
    ["tsconfig", "../tsconfig.json"],
    ["workspaces", ["../packages/*"]],
    ["include", () => true],
    ["analyze", "src/**"],
    ["importsOnly", ["!src/**"]],
    ["exclude", [true]],
    ["analyze", ["!"]],
    ["include", ["../outside/**"]],
    ["exclude", ["!src/**"]],
    ["include", ["/absolute"]],
  ] as const) {
    const sources: SourceOptions = {};
    Reflect.set(sources, field, value);
    assert.throws(
      () => defineBretelles({ linters: [oxlint({})], sources }),
      new RegExp(`sources\\.${field}`),
    );
    assert.throws(() => readProject(sources), new RegExp(`sources\\.${field}`));
  }
});
