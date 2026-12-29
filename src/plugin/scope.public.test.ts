import assert from "node:assert/strict";
import { test } from "node:test";
import { readProject } from "../index.ts";
import {
  definePlugin,
  defineRule,
  defineRules,
  missingImports,
  noCycles,
  onImport,
  onProject,
  requireFiles,
  type PluginProject,
  type RelatedFiles,
} from "../plugin.ts";
import { createFixture } from "../testing.ts";

const empty: PluginProject = { selected: new Set(), modules: new Map(), files: new Set() };
function unexpected(): never {
  throw new Error("The native visitor must not run while choosing files.");
}

await test("an opaque rule or custom resolver keeps full discovery without running any rule", () => {
  const local = defineRule({
    name: "local",
    guideline: "Check the path.",
    relatedFiles: [],
    create: unexpected,
  });
  const query = defineRule({
    name: "query",
    guideline: "Register the page.",
    create: onProject(unexpected),
  });
  const base = { name: "app", project: unexpected };
  const plugin = definePlugin({ ...base, rules: [local, query] });
  assert.equal(plugin.relatedFiles(empty), undefined);
  const custom = definePlugin({
    ...base,
    resolve: unexpected,
    rules: defineRules({
      import: { guideline: "Check the caller.", create: onImport(unexpected) },
    }),
  });
  assert.equal(custom.relatedFiles(empty), undefined);

  const bounded = definePlugin({
    ...base,
    rules: [local, { ...query, relatedFiles: ["src/[page].ts"] }],
  });
  assert.deepEqual(bounded.relatedFiles(empty), new Set(["src/[page].ts"]));
});

function plan(relatedFiles: RelatedFiles) {
  const rules = defineRules({
    links: { guideline: "Check links.", create: unexpected, relatedFiles },
  });
  return definePlugin({ name: "app", project: unexpected, rules }).relatedFiles(empty);
}

await test("custom plans cannot silently discard a generator return, a path or a promise", () => {
  assert.equal(
    plan(() => undefined),
    undefined,
  );
  assert.throws(() => plan(["../another-project.ts"]), /project-relative/);
  assert.throws(() => Reflect.apply(plan, undefined, [() => "a.ts"]), /iterable/);
  assert.throws(() => Reflect.apply(plan, undefined, [() => Promise.resolve([])]), /iterable/);
  assert.throws(
    () =>
      Reflect.apply(plan, undefined, [
        function* () {
          yield "a.ts";
          return ["b.ts"];
        },
      ]),
    /yield/,
  );
});

await test("file requirements and missing imports include non-imported reporters without executing checks", () => {
  using app = createFixture({
    files: {
      "app.ts": "export {};",
      "pages/home/entry.ts": "export {};",
      "pages/home/view.ts": "export {};",
      "pages/shop/entry.ts": 'import "page";',
      "pages/about/entry.ts": "export {};",
    },
  });
  const project = readProject({ root: app.root, scope: ["app.ts", "pages/home/view.ts"] });
  const plugin = definePlugin({
    name: "site",
    project: unexpected,
    rules: defineRules({
      files: {
        guideline: "Add metadata.",
        create: requireFiles({ in: "pages/*", files: ["meta.ts"] }),
      },
      imports: {
        guideline: "Import pages.",
        create: missingImports({ from: "app.ts", matching: { specifier: "page" } }, unexpected),
      },
    }),
  });
  assert.deepEqual(
    plugin.relatedFiles(project),
    new Set(["pages/home/entry.ts", "pages/shop/entry.ts"]),
  );
  const cycles = definePlugin({
    name: "site",
    project: unexpected,
    rules: defineRules({
      cycles: {
        guideline: "Remove the cycle.",
        create: noCycles({ groupBy: unexpected, includeTypes: true }),
      },
    }),
  });
  assert.equal(cycles.relatedFiles(project), undefined);
});
