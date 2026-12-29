import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { test } from "node:test";

import { readProject } from "../index.ts";
import { createFixture } from "../testing.ts";
import { readSnapshot, shareSnapshot } from "./snapshot.public.ts";

for (const format of ["v8", "json"] as const)
  await test(`A private ${format} snapshot checks the root and is disposed on failure`, () => {
    using app = createFixture({
      files: {
        "a.ts": 'export { a as first, a as second } from "./b.js";',
        "b.ts": "export const a=1;",
        "b.test.ts": 'import {a} from "./b.js"; use(a);',
      },
    });
    const project = readProject({
      root: app.root,
      scope: ["b.ts", "b.test.ts"],
      importsOnly: ["**/*.test.ts"],
    });
    const original = process.env.BRETELLES_PLUGIN_SNAPSHOT;
    let path = "";

    try {
      assert.throws(() => {
        using shared = shareSnapshot(
          {
            project,
            root: app.root,
            focused: true,
          },
          format,
        );
        path = shared.env.BRETELLES_PLUGIN_SNAPSHOT;

        if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o077, 0);

        assert.equal(process.env.BRETELLES_PLUGIN_SNAPSHOT, original);
        process.env.BRETELLES_PLUGIN_SNAPSHOT = path;
        const snapshot = readSnapshot(app.root);
        assert.ok(snapshot?.focused);
        assert.deepEqual(shared.project, snapshot.project);
        assert.deepEqual(snapshot.project.files, project.files);
        assert.deepEqual(snapshot.project.selected, project.selected);
        assert.deepEqual(snapshot.project.sources, project.sources);
        assert.deepEqual(snapshot.project.selectedConsumers, new Set(["b.test.ts"]));
        assert.deepEqual(snapshot.project.additionalImports, project.additionalImports);
        assert.equal(snapshot.project.additionalImports?.[0]?.target, "b.ts");
        assert.deepEqual(snapshot.project.modules.get("b.ts")?.declarations, new Set(["a"]));
        const module = snapshot.project.modules.get("a.ts");
        assert.ok(module);
        assert.equal(module.dependencies[0]?.target, "b.ts");
        assert.equal(module.forwards.length, 2);

        for (const forward of module.forwards)
          assert.equal(forward.dependency, module.dependencies[0]);

        assert.deepEqual(Object.keys(module).toSorted(), [
          "aliases",
          "chains",
          "declarations",
          "dependencies",
          "directExports",
          "file",
          "forwards",
          "globals",
          "signatures",
          "values",
        ]);
        assert.throws(() => readSnapshot("/different"), /different root/);
        throw new Error("simulate lint failure");
      }, /simulate lint failure/);
      assert.ok(path);
      assert.equal(existsSync(path), false);
    } finally {
      if (original === undefined) delete process.env.BRETELLES_PLUGIN_SNAPSHOT;
      else process.env.BRETELLES_PLUGIN_SNAPSHOT = original;
    }
  });
