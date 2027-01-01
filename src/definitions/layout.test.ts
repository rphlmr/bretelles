import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { indexLayout } from "../index.ts";
import { makeChecker } from "../../test/consumer/fixture.ts";
import { defineProject, type ProjectDefinition } from "./project.public.ts";
import { defineRules } from "./rules.public.ts";
import { matches } from "./selectors.public.ts";
import { createFixture, testLayout, testProject } from "./testing.public.ts";

const layout = {
  rootWorkspace: "container",
  production: ["web", "services"],
  publicEntries: "public-only",
  ownership: [
    { under: "web/areas", by: "feature" },
    { under: "services", by: "layer", layers: ["logic", "io"], standalone: ["startup"] },
    { under: "services/sandbox", by: "feature" },
    { under: "services/sandbox/jobs", by: "folder", groups: ["daily"] },
    { under: "services/sandbox/jobs/special", by: "layer", layers: ["data"] },
  ],
  composition: ["services/startup"],
} as const satisfies ProjectDefinition["layout"];

testLayout(defineProject({ layout: { ...layout, ownership: [] } }), {
  name: "an explicit empty root list leaves ownership to public entries alone",
  expect: {
    "src/catalog/service.ts": { owner: null },
    "src/catalog/contract.ts": { owner: null, role: "internal" },
    "src/cart/total.public.ts": { owner: "src/cart", role: "entry" },
    "src/cart/store.ts": { owner: "src/cart", role: "internal" },
  },
});

testLayout(defineProject({ layout }), {
  name: "exact roots replace inferred defaults and keep unrelated files shared",
  files: {
    "package.json": JSON.stringify({ workspaces: ["web"] }),
    "web/package.json": JSON.stringify({ name: "storefront" }),
  },
  expect: {
    "web/areas/header.ts": { owner: "web/areas", role: "internal", workspace: "web" },
    "web/areas/accounts/read.ts": { owner: "web/areas/accounts" },
    "web/areas/accounts/ids/contract.ts": { owner: "web/areas/accounts", role: "internal" },
    "web/areas/accounts/ids/list.test.public.ts": { owner: "web/areas/accounts", role: "test" },
    "web/areas/accounts/ui/view.public.jsx": { owner: "web/areas/accounts/ui", role: "entry" },
    "web/areas/accounts/ui/detail/load.ts": { owner: "web/areas/accounts/ui" },
    "web/src/features/cart/store.ts": { owner: null, usage: "production" },
    "web/src/composition/start.ts": { owner: null, composition: null },
    "web/src/clock/time.public.mjs": { owner: "web/src/clock", role: "entry" },
    "web/src/clock/parse.ts": { owner: "web/src/clock" },
    "web-old/areas/search/data.ts": { owner: null, usage: "tool", workspace: null },
    "services/startup/more/logic/start.ts": {
      owner: "services/startup",
      composition: "services/startup",
    },
  },
});

testLayout(
  defineProject({ layout: { ...layout, publicEntries: matches(/\.api\.ts$/), composition: [] } }),
  {
    name: "a custom public entry both exposes a file and starts its nested feature",
    expect: {
      "web/areas/print/ink/edit.public.ts": { owner: "web/areas/print", role: "internal" },
      "web/areas/print/ink/types.api.js": { owner: "web/areas/print", role: "internal" },
      "web/areas/print/queue/add.api.ts": { owner: "web/areas/print/queue", role: "entry" },
      "web/areas/print/queue/adapter.ts": { owner: "web/areas/print/queue" },
      "services/startup/main.ts": { owner: "services/startup", composition: null },
    },
  },
);

testLayout(
  defineProject({ layout: { extend: { featuresIn: ["lib/areas"], wireServicesIn: ["init"] } } }),
  {
    name: "an explicit extension retains both starter conventions",
    expect: {
      "src/composition/start.ts": { owner: "src/composition", composition: "src/composition" },
      "src/stock/ids/contract.ts": { owner: "src/stock/ids", role: "entry", workspace: "" },
      "lib/areas/cart/use.ts": { owner: "lib/areas/cart" },
      "init/main.ts": { owner: "init", composition: "init" },
    },
  },
);

const git = defineProject({ layout, inventory: { source: "git", exclude: ["build"] } });
testLayout(git, {
  name: "Git fixtures inherit discovery and the innermost matching ownership root",
  files: { "build/cache.ts": "const =" },
  expect: {
    "services/sandbox/mail/nested/logic/message.public.ts": {
      owner: "services/sandbox/mail/nested/logic",
    },
    "services/sandbox/mail/logic/private.ts": { owner: "services/sandbox/mail" },
    "services/sandbox/jobs/daily/reports/io/x.public.ts": {
      owner: "services/sandbox/jobs/daily/reports",
    },
    "services/sandbox/jobs/special/dev/export/data/value.ts": {
      owner: "services/sandbox/jobs/special/dev/export",
    },
  },
});

const fixtures = { "web/testing/data.ts": "const =" };
testProject(git, {
  name: "a production root controls test access without removing tooling from the graph",
  valid: [{ ...fixtures, "web-old/task.ts": 'import "../web/testing/data.js";' }],
  invalid: [
    {
      files: { ...fixtures, "web/task.ts": 'import "./testing/data.js";' },
      at: [{ file: "web/task.ts", line: 1, code: "test_import" }],
    },
  ],
});

await describe("inventory and layout", async () => {
  await it("uses the same winning policy for ownership and layer checks on every discovery path", () => {
    const source = {
      "services/shop/cart/logic/state.ts": "export const total = 0;",
      "services/shop/cart/helpers/item.ts": 'import "measure";',
      "services/shop/cart/task.public.ts": "",
      "services/shop/cart/logic/price.ts": 'import "measure";',
      "services/sandbox/mail/logic/mail.ts": 'import "measure";',
      "services/sandbox/jobs/daily/email/logic/index.ts": 'import "measure";',
      "services/startup/mail/logic/load.ts": 'import "measure";',
      "services/sandbox/jobs/special/exports/data/load.ts": 'import "measure";',
    };
    using plain = createFixture({ files: source });
    using tracked = createFixture({ files: source, inventory: "git" });
    const input = {
      layout,
      rules: ({ inLayer, markedOwners }) => [
        defineRules("forbid-import", {
          "logic/skip": {
            from: inLayer(["logic", "data"]),
            target: "measure",
            message: "Use a port.",
          },
          "tasks/skip": {
            from: markedOwners({ under: "services", marker: "task.public.ts" }).files,
            target: "measure",
            message: "Pass a clock.",
          },
        }),
      ],
    } satisfies ProjectDefinition;

    const project = defineProject(input);
    const all = project.inspect({ root: plain.root });
    const expected = [
      "services/sandbox/jobs/special/exports/data/load.ts",
      "services/shop/cart/helpers/item.ts",
      "services/shop/cart/logic/price.ts",
    ];
    assert.deepEqual(
      all.issues.map((item) => item.file),
      expected,
    );
    const fromGit = defineProject({ ...input, inventory: { source: "git" } });
    assert.deepEqual(fromGit.inspect({ root: tracked.root }), all);

    const files = Object.keys(source).map((file) => `./${file}`);
    const fixed = defineProject({ ...input, files });
    assert.deepEqual(fixed.inspect({ root: plain.root }), all);

    const [item] = project.inspect({
      root: plain.root,
      scope: ["services/shop/cart/helpers"],
    }).issues;
    assert.ok(item && "ruleId" in item);
    assert.equal(item.ruleId, "tasks/skip");
  });

  await it("keeps layers of a more specific root out of the parent inventory", () => {
    const project = defineProject({
      layout: {
        ...layout,
        ownership: [...layout.ownership, { under: "services/music/plugins", by: "feature" }],
      },
    });
    const adjacent = "services/music/helpers/cache.ts";
    using app = createFixture({
      files: { [adjacent]: "", "services/music/plugins/a/logic/read.ts": "" },
    });
    const report = project.inspect({ root: app.root, scope: [adjacent] });
    assert.equal(report.sources.find((s) => s.file === adjacent)?.owner, "services/music");
  });

  await it("does not reuse owners or markers across checkouts", () => {
    const file = "services/rental/cart/lib/persist.ts";
    const source = { [file]: "" };
    using nested = createFixture({
      files: { ...source, "services/rental/cart/logic/line.ts": "" },
    });
    using plain = createFixture({ files: source });
    const project = defineProject({ layout });
    const owner = (root: string) =>
      project.inspect({ root, scope: [file] }).sources.find((s) => s.file === file)?.owner;
    assert.equal(owner(nested.root), "services/rental/cart");
    assert.equal(owner(plain.root), "services/rental");
    assert.equal(owner(nested.root), "services/rental/cart");
  });
});

await describe("layout validation", async () => {
  await it("rejects incompatible, incomplete and ambiguous declarations before discovery", () => {
    const { production: _production, ...partial } = layout;
    for (const [invalid, reason] of [
      [partial, /production/],
      [{ ...layout, production: [] }, /production/],
      [{ ...layout, rootWorkspace: "root" }, /rootWorkspace/],
      [{ ...layout, publicEntries: async () => true }, /publicEntries/],
      [{ ...layout, composition: ["../setup"] }, /composition/],
      [{ ...layout, ownership: [{ under: "app", by: "feature", groups: ["a"] }] }, /groups/],
      [
        {
          ...layout,
          ownership: [
            { under: "app", by: "feature" },
            { under: "app", by: "folder" },
          ],
        },
        /Duplicate.*app/,
      ],
      [
        {
          ...layout,
          ownership: [
            { under: "app", by: "feature" },
            { under: "app/../ui", by: "folder" },
          ],
        },
        /under/,
      ],
      [{ ...layout, extend: { featuresIn: ["app"] } }, /rootWorkspace/],
      [{ ...layout, featuresIn: ["app"] }, /featuresIn/],
      [{ extend: {} }, /at least one/],
      [{ extend: { featuresIn: [] } }, /featuresIn/],
      [{ extend: { wireServicesIn: ["*"] } }, /wireServicesIn/],
    ] as const) {
      // @ts-expect-error Invalid layout combinations must also fail at runtime.
      assert.throws(() => defineProject({ layout: invalid }), reason);
    }
  });

  await it("identifies each former option on static definitions, spreads and factories", () => {
    for (const key of [
      "featuresIn",
      "ownership",
      "wireServicesIn",
      "owner",
      "rootWorkspace",
      "isTool",
      "isPublicFile",
    ]) {
      const bad = { [key]: true, layout };
      assert.throws(() => defineProject(bad), new RegExp(`${key}.*layout`));
      assert.throws(
        () => defineProject(() => bad).inspect({ root: "/unavailable" }),
        new RegExp(`${key}.*layout`),
      );
    }
  });

  await it("rejects unsupported project options before scanning", () => {
    using app = makeChecker();
    app.configure(
      [
        'import { defineProject } from "./definitions/project.public.ts";',
        'export default defineProject({featuresIn:["lib/areas"]});',
      ].join("\n"),
    );
    const failure = app.check(["--json"], 2);
    assert.equal(failure.stdout, "");
    assert.match(failure.stderr, /featuresIn.*layout\.ownership.*layout\.extend/);
  });
});

await describe("indexLayout", async () => {
  await it("matches the project scan with nested entries, layers and explicit workspaces", () => {
    const source = {
      "package.json": JSON.stringify({ workspaces: ["web"] }),
      "web/package.json": JSON.stringify({ name: "site" }),
      "web/areas/cart/lines/view.public.ts": "",
      "web/areas/cart/lines/quantity.ts": "",
      "web/areas/cart/lines/test-support.ts": "",
      "web/areas/cart/ids/sample.public.ts": "",
      "web/areas/cart/ids/read.ts": "",
      "services/shop/cart/logic/price.ts": "",
      "services/shop/cart/help/format.ts": "",
      "services/startup/main.ts": "",
      "tools/script.ts": "",
      "tools/ambient.d.ts": "",
    };
    using fixture = createFixture({ files: source });
    const policy = { ...layout, testFiles: (file: string) => file.endsWith("sample.public.ts") };
    const report = defineProject({ layout: policy }).inspect({ root: fixture.root });
    const calls: string[] = [];
    const files = Object.keys(source).toReversed();
    const indexed = indexLayout({
      layout: {
        ...policy,
        testFiles(file) {
          calls.push(file);
          return policy.testFiles(file);
        },
      },
      workspaces: ["web"],
      files: [...files, ...files],
    });
    assert.deepEqual([...indexed.values()], report.sources);
    assert.deepEqual(calls, [...indexed.keys()]);
    assert.equal(indexed.get("web/areas/cart/lines/quantity.ts")?.owner, "web/areas/cart/lines");
    assert.equal(indexed.get("web/areas/cart/ids/read.ts")?.owner, "web/areas/cart");
    assert.equal(indexed.get("web/areas/cart/ids/sample.public.ts")?.role, "test");
  });

  await it("recomputes ownership from the supplied paths alone", () => {
    const file = "src/catalog/lines/price.ts";
    const files = [file, "src/catalog/contract.ts"];
    const nested = indexLayout({ files: [...files, "src/catalog/lines/view.public.ts"] });
    assert.equal(nested.get(file)?.owner, "src/catalog/lines");
    assert.equal(indexLayout({ files }).get(file)?.owner, "src/catalog");
    assert.equal(indexLayout({ files: [] }).size, 0);
  });

  await it("checks custom entry decisions before assigning a nested owner", () => {
    const file = "web/areas/cart/lines/price.ts";
    const files = [file, "web/areas/cart/lines/list.api.ts"];
    const policy = { ...layout, publicEntries: matches(/\.api\.ts$/) };
    assert.equal(indexLayout({ files, layout: policy }).get(file)?.owner, "web/areas/cart/lines");
    for (const publicEntries of [() => 1, () => Promise.reject(new Error("Async entry"))]) {
      assert.throws(
        // @ts-expect-error JavaScript selectors must also return synchronous booleans.
        () => indexLayout({ files, layout: { ...layout, publicEntries } }),
        /isPublicFile.*boolean/,
      );
    }
  });

  await it("rejects ambiguous inputs before classifying a source", () => {
    let calls = 0;
    const policy = {
      ...layout,
      testFiles() {
        calls++;
        return false;
      },
    };
    for (const input of [
      { files: ["src/index.ts", "../other.ts"] },
      { files: ["src/index.ts"], workspaces: ["apps/*"] },
    ]) {
      assert.throws(() => indexLayout({ ...input, layout: policy }), /project-relative/);
    }
    assert.throws(
      () => indexLayout({ files: ["src/index.ts"], layout: { ...policy, composition: ["!app"] } }),
      /project-relative directory/,
    );
    assert.equal(calls, 0);
    for (const testFiles of [() => 1, () => Promise.reject(new Error("Async test"))]) {
      assert.throws(
        // @ts-expect-error A JavaScript caller may return a truthy non-boolean.
        () => indexLayout({ files: ["src/index.ts"], layout: { ...layout, testFiles } }),
        /testFiles must return a boolean/,
      );
    }
  });
});
