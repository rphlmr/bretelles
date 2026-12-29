import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readProject } from "./index.ts";
import { perProject } from "./plugin.ts";
import { createFixture } from "./testing.ts";

await test("edits use the compiler's virtual filesystem without changing the next snapshot or disk", () => {
  const file = "src/view.ts";
  const entry = "src/model.ts";
  const text = "export {};";
  using fixture = createFixture({ files: { [file]: text, [entry]: text } });
  const options = { root: fixture.root };
  const edited = readProject({ ...options, edits: { [file]: 'import "./model.js";' } });
  assert.equal(edited.imports({ from: file, target: entry }).length, 1);
  assert.equal(readFileSync(join(fixture.root, file), "utf8"), text);
  assert.equal(readProject(options).imports().length, 0);
  assert.throws(() => readProject({ ...options, edits: { "other.ts": "" } }), /existing analyzed/);
  assert.throws(
    () => readProject({ ...options, edits: { [entry]: "" }, analyze: ["!src/model.ts"] }),
    /existing analyzed/,
  );
  assert.throws(() => readProject({ ...options, edits: { [entry]: "const = ;" } }), /model.ts/);
});

await test("perProject reuses a derived lookup only within the same snapshot", () => {
  using app = createFixture({ files: { "src/a.ts": "export {};", "src/b.ts": "export {};" } });
  const lookup = perProject((project) => ({ total: project.files.size }));
  const project = readProject({ root: app.root });
  assert.equal(lookup(project), lookup(project));
  assert.equal(lookup(project).total, 2);
  assert.equal(lookup(readProject({ root: app.root, files: ["src/a.ts"] })).total, 1);
});

await test("Object facts preserve the fields and positions of each marked literal", () => {
  using app = createFixture({
    files: {
      "src/form.ts": [
        "const defaults = { ...base };",
        "export const form = { [marker]: true, nested: {...base},",
        "  ...fields,",
        "  [dynamic]: value };",
        "const unrelated = { marker: true, ...base };",
      ].join("\n"),
    },
  });
  const project = readProject({ root: app.root });
  const fields = project.modules
    .get("src/form.ts")
    ?.objects.find((literal) =>
      literal.fields.some((field) => field.computed && field.name === "marker"),
    )?.fields;
  assert.ok(fields);
  assert.deepEqual(
    fields
      .filter((field) => field.kind === "spread" || (field.computed && field.name !== "marker"))
      .map((field) => field.line),
    [3, 4],
  );
});
