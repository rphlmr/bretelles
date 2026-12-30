import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { defineBretelles } from "../index.ts";
import { configureRules, oxlint, type OxlintRuleName } from "./oxlint.ts";
import { nativeFixture } from "../../test/helpers/native.ts";
import { createFixture } from "../testing.ts";

const native = {
  rules: { "no-console": "off", "no-debugger": "warn", "no-alert": ["off", {}] },
  overrides: [
    { files: ["src/**/*.ts"], rules: { "no-console": ["error", {}], "no-alert": 0 } },
    { files: ["test/**/*.ts"], rules: { "no-eval": 2 } },
  ],
};

await test("inline guidelines split from native settings without mutating config or options", () => {
  const limits: ["error", { max: number }] = ["error", { max: 2 }];
  const input = {
    "max-params": { rule: limits, guideline: "Use named parameters." },
    "no-console": "off",
    "shop/layer": { rule: "warn", guideline: "Import from the public entry." },
  } as const;
  const configured = configureRules(input);
  const { rules, guidelines } = configured;

  assert.equal(rules["max-params"], limits);
  assert.equal(input["max-params"].rule, limits);
  assert.deepEqual(rules, { "max-params": limits, "no-console": "off", "shop/layer": "warn" });
  assert.deepEqual(guidelines, {
    "max-params": { guideline: "Use named parameters." },
    "shop/layer": { guideline: "Import from the public entry." },
  });
  assert.deepEqual(oxlint(configured).guidance, oxlint(guidelines).guidance);

  for (const invalid of [
    { rule: "warn" },
    { guideline: "Fix it." },
    { rule: "warn", guideline: " " },
    { rule: "error", guideline: "Help.", message: "Extra" },
  ]) {
    assert.throws(
      () => Reflect.apply(configureRules, undefined, [{ "max-params": invalid }]),
      /rule and guideline/,
    );
  }
});

await test("Oxlint rejects conflicting native aliases without merging independent settings", () => {
  for (const [first, second] of [
    ["react/rules-of-hooks", "react-hooks/rules-of-hooks"],
    ["typescript/no-explicit-any", "@typescript-eslint/no-explicit-any"],
    ["no-unused-vars", "typescript/no-unused-vars"],
    ["@typescript-eslint/no-shadow", "eslint/no-shadow"],
    ["import/no-cycle", "import-x/no-cycle"],
    ["@next/next/no-img-element", "nextjs/no-img-element"],
    ["jsx-a11y-x/alt-text", "jsx_a11y/alt-text"],
    ["react_perf/jsx-no-new-array-as-prop", "react-perf/jsx-no-new-array-as-prop"],
  ] as const) {
    assert.throws(
      () => configureRules({ [first]: "warn", [second]: "off" }),
      /Duplicate Oxlint settings/,
    );
    assert.throws(
      () => oxlint({ [first]: { guideline: "A" }, [second]: { guideline: "B" } }),
      /Duplicate Oxlint guidance/,
    );
  }

  const separate = {
    "require-await": "error",
    "typescript/require-await": "warn",
    "no-implied-eval": "warn",
    "@typescript-eslint/no-implied-eval": "error",
    "@team/react/rules-of-hooks": "off",
    "@team/react-hooks/rules-of-hooks": "warn",
  } as const;
  assert.deepEqual(configureRules(separate).rules, separate);
});

await test("registering plugins without defaults checks each namespace and preserves an explicit preset", () => {
  const shop = {
    meta: { name: "@acme/eslint-plugin-shop" },
    rules: { boundary: {}, internal: {} },
  } as const;
  const routes = { meta: { name: "routes" }, rules: { handler: {} } } as const;
  const plugins = [{ name: "cart", plugin: shop }, routes] as const;
  const preset = {
    "cart/boundary": "warn",
    "routes/handler": "off",
    "other/check": "error",
  } as const;
  const configured = configureRules(preset, { plugins });
  assert.deepEqual(configured, { rules: preset, guidelines: {}, reviewWarnings: [] });
  assert.deepEqual(configureRules({}, { plugins }).rules, {});
  assert.throws(
    () =>
      Reflect.apply(configureRules, undefined, [{ "@acme/shop/internal": "error" }, { plugins }]),
    /Use cart\/internal/,
  );
  assert.throws(
    () => Reflect.apply(configureRules, undefined, [{ "routes/typo": "error" }, { plugins }]),
    /Unknown plugin rule/,
  );
  assert.throws(
    () => Reflect.apply(configureRules, undefined, [preset, { plugins, review: [] }]),
    /defaultSeverity/,
  );
  assert.throws(
    () => Reflect.apply(oxlint, undefined, [configured, { reviewWarnings: ["cart/internal"] }]),
    /Unknown configured rule/,
  );
});

await test("plugin defaults cover each namespace, allow overrides and reject unknown or duplicate IDs", () => {
  const shop = { meta: { name: "shop" }, rules: { internal: {}, external: {} } } as const;
  const routes = { meta: { name: "routes" }, rules: { load: {}, path: {} } } as const;
  const configured = configureRules(
    { "routes/path": "off" },
    { plugins: [shop, routes], defaultSeverity: "error", review: ["shop/external", "routes/load"] },
  );
  assert.deepEqual(configured.rules, {
    "shop/internal": "error",
    "shop/external": "warn",
    "routes/load": "warn",
    "routes/path": "off",
  });
  assert.deepEqual(configured.reviewWarnings, ["shop/external", "routes/load"]);
  assert.deepEqual(configured.guidelines, {});
  assert.throws(() => oxlint({ ...configured, reviewWarnings: [" "] }), /review|character/i);
  assert.throws(
    () => configureRules({}, { plugins: [shop, shop], defaultSeverity: "warn" }),
    /Duplicate plugin namespace "shop"/,
  );
  assert.throws(
    () =>
      Reflect.apply(configureRules, undefined, [
        {},
        { plugins: [shop], defaultSeverity: "error", review: ["routes/load"] },
      ]),
    /Unknown plugin rule "routes\/load"/,
  );
});

await test("Oxlint uses exactly one native ID for each plugin registration", () => {
  for (const prefix of ["eslint-plugin", "oxlint-plugin"] as const) {
    for (const [name, id] of [
      [`${prefix}-shop`, "shop/check"],
      [`@acme/${prefix}`, "@acme/check"],
      [`@acme/${prefix}-shop`, "@acme/shop/check"],
    ] as const) {
      const plugin = { meta: { name }, rules: { check: {} } };
      const configured = configureRules(
        {},
        { plugins: [plugin], defaultSeverity: "error", review: [id] },
      );
      assert.deepEqual(configured.rules, { [id]: "warn" });
      assert.deepEqual(configured.reviewWarnings, [id]);
    }
  }

  const shop = { meta: { name: "@acme/eslint-plugin-shop" }, rules: { check: {} } } as const;
  const alias = { name: "policy", plugin: shop } as const;
  const defaults = { plugins: [alias], defaultSeverity: "error" } as const;
  const configured = configureRules({ "policy/check": "off", "third/other": "warn" }, defaults);
  assert.deepEqual(configured.rules, { "policy/check": "off", "third/other": "warn" });

  for (const invalid of [
    "@acme/eslint-plugin-shop/check",
    "@acme/shop/check",
    "policy/check/extra",
    "policy/typo",
  ]) {
    assert.throws(
      () => Reflect.apply(configureRules, undefined, [{ [invalid]: "off" }, defaults]),
      /Unknown plugin rule/,
    );
  }

  assert.throws(
    () =>
      Reflect.apply(configureRules, undefined, [
        { "policy/check": "off" },
        { ...defaults, review: ["policy/check"] },
      ]),
    /reviewWarnings/,
  );
  assert.throws(
    () => Reflect.apply(oxlint, undefined, [configured, { reviewWarnings: ["policy/typo"] }]),
    /Unknown configured rule/,
  );
});

await test("Oxlint guidance accepts stale names but rejects malformed entries, duplicate rules and severity changes", () => {
  const direct = oxlint({
    rules: { guideline: "A" },
    guidelines: { guideline: "B" },
    reviewWarnings: { guideline: "C" },
  });
  assert.deepEqual(
    direct.guidance?.map(({ name }) => name),
    ["rules", "guidelines", "reviewWarnings"],
  );
  const name: OxlintRuleName<typeof native> = "no-eval";
  const rule = { name, guideline: "Use a parser." };
  assert.throws(() => oxlint({ "no-debugger": { guideline: " " } }), /guideline/);
  assert.throws(() => oxlint({ "no-debugger": rule }), /rule key/);
  assert.throws(
    () => oxlint({ "no-debugger": { guideline: "A" }, "eslint/no-debugger": { guideline: "B" } }),
    /Duplicate/,
  );
  const severity = { guideline: "Check this.", severity: "warn" };
  assert.throws(() => oxlint({ [name]: severity }), /Configure "severity" in Oxlint/);

  for (const field of ["message", "help"]) {
    assert.throws(
      () => oxlint({ [name]: { guideline: "Check.", [field]: "old" } }),
      /Only guideline/,
    );
  }

  const old = { denyWarnings: true, rules: {} };
  assert.throws(() => oxlint({}, old), /rules/);

  const removed = { denyWarnings: true, shareProject: true };
  assert.throws(() => oxlint({}, removed), /shareProject/);

  const lint = oxlint<typeof native>({
    [name]: { guideline: rule.guideline },
    "no-alert": { guideline: "Disabled." },
  });
  assert.throws(() => defineBretelles({ linters: [lint, lint] }), /Duplicate linter/);
});

await test("Oxlint one process handles multiple annotations without filtering unmapped diagnostics or changing native status", () => {
  const file = "src/demo.ts";
  const codes = ["eslint(no-debugger)", "eslint(no-console)", "plugin(extra)"];
  const diagnostics = codes.map((code) => ({
    code,
    message: code,
    filename: file,
    help: "native",
    severity: "warning",
    labels: [{ span: { offset: 0, line: 1, column: 1 } }],
  }));
  using app = nativeFixture({
    program: "oxlint",
    output: { number_of_files: 1, diagnostics },
    status: 1,
    inventory: [file],
    files: { [file]: "debugger;" },
  });
  const linter = oxlint(
    {
      "no-debugger": { guideline: "breakpoint" },
      "no-console": { guideline: "use the logger" },
    },
    {
      denyWarnings: true,
      disableNestedConfig: true,
    },
  );
  const result = linter.run({ root: app.root, scope: [file] });
  assert.deepEqual(result.checkedFiles, [file]);
  assert.deepEqual(app.args(), [
    "--format",
    "json",
    "--deny-warnings",
    "--disable-nested-config",
    join(app.root, file),
  ]);
  assert.ok(result.failed);
  assert.deepEqual(
    result.findings.map((f) => [f.rule, f.message, f.guideline]),
    [
      ["no-debugger", codes[0], "breakpoint"],
      ["no-console", codes[1], "use the logger"],
      ["plugin/extra", codes[2], undefined],
    ],
  );
  assert.deepEqual(
    result.findings.map((f) => f.original),
    diagnostics,
  );
  assert.throws(
    () => linter.run({ root: app.root, scope: ["../escape.ts"] }),
    /outside the project/,
  );
});

await test("Oxlint a failed lookup for unresolved guidance warns once per name without breaking the lint pass", () => {
  using app = createFixture({
    files: {
      "node_modules/oxlint/package.json": JSON.stringify({ name: "oxlint", type: "module" }),
      "node_modules/oxlint/bin/oxlint": [
        'import {appendFileSync} from "node:fs";',
        'if (process.argv.includes("--print-config")) {',
        '  appendFileSync("lookups","x");',
        "  process.exitCode = 2;",
        "} else console.log(JSON.stringify({number_of_files:1,diagnostics:[]}));",
      ].join("\n"),
    },
  });
  const result = oxlint(
    {
      "no-alert": { guideline: "Use a dialog." },
      "no-debugger": { guideline: "Remove breakpoints." },
    },
    { denyWarnings: true },
  ).run({ root: app.root, scope: [] });
  assert.equal(result.failed, false);
  assert.equal(result.configWarnings?.length, 2);
  assert.equal(readFileSync(join(app.root, "lookups"), "utf8"), "x");
});

function registration(name: string, files: string[]) {
  return `import {definePlugin, defineRule} from "${new URL("../plugin.ts", import.meta.url).href}";
  export default definePlugin({name:"${name}", sources:{}, rules:[
    defineRule({name:"rule", guideline:"Check this.", relatedFiles:${JSON.stringify(files)}, rule:() => ({})}),
  ]});`;
}

await test("Oxlint visits the union of plugin reporters once and checks native coverage", () => {
  const inventory = ["entry.ts", "registry.ts", "caller.ts", "unrelated.ts"];
  const selected = new Set(["entry.ts"]);
  const project = { files: new Set(inventory), selected, modules: new Map() };
  const lint = oxlint();

  function run(checked: number) {
    using app = nativeFixture({
      program: "oxlint",
      inventory,
      files: {
        ".oxlintrc.json": JSON.stringify({
          jsPlugins: ["./a.ts"],
          rules: { "a/rule": "error" },
          overrides: [{ files: ["**/*.ts"], jsPlugins: ["./b.ts"], rules: { "b/rule": "warn" } }],
        }),
        "a.ts": registration("a", ["caller.ts", "ignored.ts"]),
        "b.ts": registration("b", ["registry.ts", "caller.ts"]),
      },
      output: { number_of_files: checked, diagnostics: [] },
    });
    const result = lint.run({ root: app.root, scope: [...selected], snapshot: { project } });
    assert.deepEqual(app.args(), [
      "--format",
      "json",
      ...inventory.slice(0, 3).map((file) => join(app.root, file)),
    ]);

    return result;
  }

  assert.equal(run(3).checked, 3);
  assert.throws(() => run(2), /incomplete file list/);
});

await test("Oxlint invalid linter output and empty scans cannot look like success", () => {
  for (const output of [
    "Error loading a plugin",
    JSON.stringify({ number_of_files: 0, diagnostics: [] }),
    JSON.stringify({ number_of_files: 1, diagnostics: [] }),
  ]) {
    using app = createFixture({
      files: {
        "node_modules/oxlint/package.json": JSON.stringify({ name: "oxlint", type: "module" }),
        "node_modules/oxlint/bin/oxlint": `console.log(${JSON.stringify(output)}); process.exitCode = 1;`,
      },
    });
    const linter = oxlint({});
    assert.throws(
      () => linter.run({ root: app.root, scope: [] }),
      /could not complete|number_of_files|failed without diagnostics/,
    );
  }
});

await test("review warnings preserve native failures, original evidence and the order of project advice", () => {
  const guide = { "team/audit": { guideline: "Check the public contract." } };
  const reviewWarnings = ["team/audit"];
  const linter = oxlint(guide, { denyWarnings: true, reviewWarnings });
  assert.equal(defineBretelles({ linters: [linter] }).linters[0], linter);
  using empty = createFixture({ files: {} });
  assert.throws(
    () => oxlint({}, { reviewWarnings }).run({ root: empty.root, scope: [] }),
    /guideline/,
  );

  const audit = {
    code: "team(audit)",
    message: "Unknown caller.\nBretelles · Check the webhook.",
    filename: "src.ts",
    severity: "warning",
    labels: [{ span: { offset: 0, line: 1, column: 1 } }],
  };
  function run(diagnostics: (typeof audit)[], status = 0) {
    using app = nativeFixture({
      program: "oxlint",
      output: { number_of_files: 1, diagnostics },
      status,
    });
    const result = linter.run({ root: app.root, scope: [] });
    assert.ok(!app.args().includes("--deny-warnings"));

    return result;
  }

  const clean = run([audit]);
  const [review] = clean.findings;
  assert.equal(clean.failed, false);
  assert.equal(clean.failure, undefined);
  assert.equal(review?.review, true);
  assert.equal(review?.severity, "warning");
  assert.equal(review?.message, "Unknown caller.");
  assert.equal(review?.guideline, "Check the public contract.\nCheck the webhook.");
  assert.deepEqual(review?.original, audit);
  const unexplained = run([audit], 1);
  assert.ok(unexplained.failed);
  assert.deepEqual(unexplained.failure, { kind: "native-exit", exitCode: 1 });
  const mixed = run([audit, { ...audit, code: "eslint(no-debugger)" }]);
  assert.ok(mixed.failed);
  assert.deepEqual(mixed.failure, {
    kind: "warning-limit",
    limit: 0,
    count: 1,
    includesReviews: false,
  });
  assert.equal(mixed.findings[1]?.message, audit.message);
  assert.ok(!mixed.findings[1]?.review);
  const promoted = run([{ ...audit, severity: "error" }], 1);
  assert.ok(promoted.failed);
  assert.equal(promoted.failure, undefined);
  assert.ok(!promoted.findings[0]?.review);
});
