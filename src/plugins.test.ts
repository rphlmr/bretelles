import { test } from "node:test";
import assert from "node:assert/strict";
import { defineRules, defineProject, definePreset, files } from "./index.ts";
import { maxParameters } from "./signatures.ts";
import { headlessFeatures, react, workflows } from "./presets.ts";
import { createFixture } from "./testing.ts";
import { kebabCasePaths } from "./paths.ts";
import { explicitMembers } from "./contracts.ts";

await test("extensions retain inherited conventions, marker checks and local diagnostics", () => {
  const under = "app/services";
  const base = definePreset({
    extends: [headlessFeatures({ under }), workflows({ under })],
    rules: [],
  });
  const custom = definePreset({
    extends: [base],
    rules: [
      defineRules("forbid-import", {
        "shop/ui": {
          from: files({ under }),
          target: "react",
          message: "Move this to the storefront.",
        },
      }),
    ],
  });
  using fixture = createFixture({
    files: {
      "app/services/orders/contract.ts": "",
      "app/services/orders/workflow.public.ts": 'import "react";\nfetch("/orders");',
      "app/services/basket/buy.ts": 'import "../orders/contract.js";',
    },
  });
  const options = { root: fixture.root };
  const report = defineProject({ presets: [custom] }).inspect(options);
  assert.deepEqual(
    report.issues.map((issue) => ("ruleId" in issue ? issue.ruleId : issue.code)),
    ["private_import", "shop/ui", "workflow/effects"],
  );
  const second = defineProject({ presets: [base] }).inspect(options);
  assert.ok(
    second.issues.some((issue) => "ruleId" in issue && issue.ruleId === "headless/dependencies"),
  );
  const cycle: { rules: []; extends: (typeof base)[] } = { rules: [], extends: [] };
  cycle.extends.push(cycle);
  assert.throws(() => defineProject({ presets: [cycle] }), /Circular preset/);
});

await test("source checks are opt-in except for inline suppressions", () => {
  using fixture = createFixture({
    files: {
      "src/app/example.ts":
        "// oxlint-disable-next-line max-params\nexport function save(a,b,c) {}",
      "src/app/inject.ts": "class Handler { constructor(@Inject() a, b, c) {} }",
      "src/app/plain.ts": "class Handler { constructor(a,b,c) {} }",
    },
  });
  const options = { root: fixture.root };
  const base = defineProject({}).inspect(options);
  assert.deepEqual(
    base.issues.map((i) => i.code),
    ["lint_disable"],
  );
  const signature = maxParameters({ max: 2 });
  const team = definePreset({ rules: [signature] });
  const project = defineProject({ presets: [team] });
  const report = project.inspect(options);
  assert.deepEqual(
    report.reviews.map((item) => item.file),
    ["src/app/inject.ts"],
  );
  assert.deepEqual(
    report.issues.map((item) => item.file),
    ["src/app/example.ts", "src/app/example.ts", "src/app/plain.ts"],
  );
  assert.throws(
    () => defineProject({ rules: [signature], presets: [team] }).inspect(options),
    /Duplicate source check/,
  );
  assert.throws(() => maxParameters({ max: -1 }), /non-negative/);
});

await test("React scope and source checks compose with project rules", () => {
  const code = 'const R = await import("react"); R.useEffect(run);';
  using fixture = createFixture({
    files: { "src/BadDir/view.tsx": code, "src/adapter/map.tsx": code },
  });
  const project = defineProject({
    presets: [react({ from: files({ except: ["src/adapter/map.tsx"] }) })],
    rules: () => [kebabCasePaths("strict"), explicitMembers(["commands"])],
  });
  const report = project.inspect({ root: fixture.root });
  assert.deepEqual(report.issues.map((i) => i.code).toSorted(), [
    "restricted_import",
    "source_path",
  ]);
  assert.ok(report.issues.every((i) => i.file === "src/BadDir/view.tsx"));
});

await test("a container root keeps adjacent owners and classifies custom tests once", () => {
  const visited = new Set<string>();
  const project = defineProject({
    layout: {
      rootWorkspace: "container",
      production: "all",
      publicEntries: "public-only",
      testFiles: (file) => {
        assert.equal(visited.has(file), false);
        visited.add(file);
        return file.startsWith("src/spec/");
      },
      ownership: [{ under: "src", by: "layer", layers: ["logic"] }],
      composition: [],
    },
    rules: ({ markedOwners }) => [
      maxParameters({
        max: 2,
        reviewInterface: (name, kind) => name === "Ports" && kind === "function-type",
      }),
      defineRules({
        "ports/network": {
          kind: "forbid-global",
          from: markedOwners({ under: "src", marker: "marker.ts" }).files,
          names: ["fetch"],
          message: "Use the port.",
        },
      }),
    ],
  });
  using fixture = createFixture({
    files: {
      "src/logic/index.ts": "",
      "src/red/port.ts": "interface Ports { run(a:A,b:B,c:C):void;\n send:(a:A,b:B,c:C)=>void }",
      "src/blue/store.ts": 'import "../red/port.ts";\nimport "../spec/marker.ts";',
      "src/spec/marker.ts": "invalid syntax",
      "src/__fixtures__/marker.ts": "fetch(url);",
    },
  });
  const report = project.inspect({ root: fixture.root });
  assert.deepEqual(report.issues.map((i) => i.code).toSorted(), [
    "max_parameters",
    "private_import",
    "restricted_global",
    "test_import",
  ]);
  assert.deepEqual(
    report.reviews.map((i) => i.line),
    [2],
  );
  assert.equal(visited.size, 5);
});

await test("a direct layer only groups adjacent folders under an explicit owner", () => {
  for (const direct of [false, true]) {
    using fixture = createFixture({
      files: {
        "src/orders/tasks/save.ts": 'import "../log/write.ts";',
        "src/orders/log/write.ts": "export const write = 1;",
        ...(direct ? { "src/orders/domain/order.ts": "" } : {}),
      },
    });
    for (const root of [undefined, "container", "owner"] as const) {
      const project = defineProject({
        layout: {
          rootWorkspace: "package",
          production: "all",
          publicEntries: "public-only",
          ownership: [
            { under: "src/orders", by: "layer", layers: ["domain"], ...(root && { root }) },
          ],
          composition: [],
        },
      });
      for (const scope of [[], ["src/orders/log"]]) {
        const report = project.inspect({ root: fixture.root, scope });
        assert.deepEqual(
          report.issues.map((issue) => issue.code),
          direct && root === "owner" ? [] : ["private_import"],
          JSON.stringify({ direct, root, scope }),
        );
      }
    }
  }
});
