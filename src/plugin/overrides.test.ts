import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { oxlint } from "../adapters/oxlint.ts";
import { runLint } from "../testing.ts";

import { caller, target } from "../../test/helpers/scoped.ts";

const fixture = fileURLToPath(new URL("../../test/helpers/scoped.ts", import.meta.url));

function plugin(name: string) {
  return `export { ${name} as default } from ${JSON.stringify(fixture)}`;
}

function check({
  overrides = [],
  scope,
  ignorePatterns = [],
  source = 'debugger;\nimport "../store/private.ts";\nimport "./local.ts";',
  strict = true,
}: {
  overrides?: object[];
  scope: string[];
  ignorePatterns?: string[];
  source?: string;
  strict?: boolean;
}) {
  const rules = { "shop/first": "error", "shop/fallback": "error", "shop/direct": "error" };
  return runLint(oxlint(), {
    dependencies: ["oxlint"],
    strict,
    scope,
    files: {
      "plugin.ts": plugin("imports"),
      "oxlint.config.ts": `export default ${JSON.stringify({
        jsPlugins: ["./plugin.ts"],
        categories: { correctness: "off" },
        rules: { ...rules, "no-debugger": "error" },
        ignorePatterns,
        overrides,
      })}`,
      [target]: "export const key = 1;",
      [caller]: source,
      "src/view/local.ts": "debugger;",
    },
  });
}

const off = { "shop/first": "off", "shop/fallback": "off", "shop/direct": "off" };
await test("strict only includes directives masking active incoming reports and keeps coverage local", () => {
  const source = [
    "// oxlint-disable-next-line no-debugger",
    "debugger;",
    "// oxlint-disable-next-line shop/direct, shop/first",
    'import "../store/private.ts";',
    'import "./local.ts"; // oxlint-disable-line shop/direct',
  ].join("\n");
  const options = { scope: [target], source };
  const report = check(options);
  assert.equal(report.failed, true);
  assert.deepEqual(report.checkedFiles, [target]);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(
    report.directives?.map(({ at }) => [at.file, at.line]),
    [[caller, 3]],
  );

  for (const extra of [
    { strict: false },
    { ignorePatterns: [caller] },
    { overrides: [{ files: [caller], rules: off }] },
  ]) {
    const bypass = check({ ...options, ...extra });
    assert.equal(bypass.failed, false);
    assert.equal(bypass.directives, undefined);
  }
});

await test("a target cannot reactivate rules disabled on the importer", () => {
  const report = check({ overrides: [{ files: [caller], rules: off }], scope: [target] });
  assert.equal(report.checked, 2);
  assert.deepEqual(report.findings, []);
  assert.equal(report.failed, false);
});

await test("a target cannot disable incoming imports or override the importer's winning rule", () => {
  const overrides = [
    { files: [target], rules: off },
    { files: [caller], rules: { "shop/first": "off", "shop/fallback": "warn" } },
  ];
  const report = check({ overrides, scope: [target] });
  assert.deepEqual(
    report.findings
      .map(({ rule, at, severity }) => [rule, at.file, at.line, severity])
      .toSorted((a, b) => a.join().localeCompare(b.join())),
    [
      ["shop/direct", caller, 2, "error"],
      ["shop/fallback", caller, 2, "warning"],
    ],
  );
  assert.equal(report.failed, true);
});

await test("overlapping paths do not duplicate reports, even with both endpoints selected", () => {
  const result = check({ scope: [target, "src/view", caller] });
  assert.equal(result.checked, 3);
  const issues = result.findings.filter(({ at }) => at.file === caller && at.line === 2);
  assert.deepEqual(issues.map(({ rule }) => rule).toSorted(), ["shop/direct", "shop/first"]);
  assert.ok(result.findings.some(({ rule }) => rule === "no-debugger"));
});

await test("a native ignore hides the importer and a skipped target cannot pass silently", () => {
  const result = check({ scope: [target], ignorePatterns: [caller] });
  assert.equal(result.checked, 1);
  assert.deepEqual(result.findings, []);
  assert.equal(result.failed, false);
  assert.throws(
    () => check({ scope: [target, caller], ignorePatterns: [target] }),
    /checked no files under "src\/store\/private.ts"/,
  );
});

await test("native import/no-cycle follows unlinted dependencies and strict stays on the selection", () => {
  const options = {
    files: {
      "plugin.ts": plugin("imports"),
      ".oxlintrc.json": JSON.stringify({
        plugins: ["import"],
        jsPlugins: ["./plugin.ts"],
        categories: { correctness: "off" },
        rules: { "import/no-cycle": "error", "no-debugger": "error" },
        overrides: [{ files: ["src/d.js"], rules: { "shop/direct": "warn" } }],
      }),
      "src/a.js": 'import "./b.js";',
      "src/b.js": 'import "./c.js";',
      "src/c.js": 'import "./d.js";',
      "src/d.js": '// oxlint-disable-next-line no-debugger\ndebugger;\nimport "./a.js";',
    },
    scope: ["src/a.js"],
    dependencies: ["oxlint"],
  };
  const report = runLint(oxlint(), options);
  assert.equal(report.checked, 2);
  assert.equal(report.directives, undefined);
  assert.deepEqual(
    report.findings
      .toSorted((a, b) => a.at.file.localeCompare(b.at.file))
      .map(({ rule, at }) => [rule, at.file]),
    [
      ["import/no-cycle", "src/a.js"],
      ["shop/direct", "src/d.js"],
    ],
  );
});

await test("a shared project query keeps the declaring file's severity and drops unrelated findings", () => {
  const files = {
    "plugin.ts": plugin("bounded"),
    "src/spare.ts": "debugger;",
    ".oxlintrc.json": JSON.stringify({
      jsPlugins: ["./plugin.ts"],
      categories: { correctness: "off" },
      rules: { "shop/register": "off", "no-debugger": "error" },
      overrides: [{ files: [caller], rules: { "shop/register": "warn" } }],
    }),
    [caller]: "export const page = 1;\ndebugger;",
    [target]: "export const pages = [];",
  };
  const options = { files, scope: [target], dependencies: ["oxlint"] };
  const warn = runLint(oxlint(), {
    ...options,
    files: { ...files, "plugin.ts": plugin("unknown") },
  });
  assert.ok(warn.checked > 2);
  assert.equal(warn.failed, false);
  assert.deepEqual(
    warn.findings.map(({ at, severity, original }) => [at.file, severity, original.message]),
    [[caller, "warning", "Missing."]],
  );
  assert.equal(warn.findings[0]?.guideline, "Register each page.");
  const denied = runLint(oxlint({}, { denyWarnings: true }), options);
  assert.equal(denied.checked, 2);
  assert.equal(denied.failed, true);
  assert.deepEqual(denied.findings, warn.findings);

  // Oxlint leaves this zero-width diagnostic visible. The directive still targets it.
  const sameLine = runLint(oxlint(), {
    ...options,
    files: {
      ...files,
      [caller]: "export const page = 1; // oxlint-disable-line shop/register\ndebugger;",
    },
  });
  assert.deepEqual(sameLine.findings, warn.findings);
  assert.equal(sameLine.failed, true);
  assert.deepEqual(
    sameLine.directives?.map(({ rule, at }) => [rule, at.file, at.line]),
    [["bretelles/no-inline-config", caller, 1]],
  );
});

await test("registry, group cycles and importsOnly preserve the reporter even without a direct import", () => {
  const reporter = "features/shop/use.ts";
  const declaration = "features/support/log.ts";
  const files = {
    "plugin.ts": plugin("architecture"),
    ".oxlintrc.json": JSON.stringify({
      jsPlugins: ["./plugin.ts"],
      categories: { correctness: "off" },
      rules: {
        "app/register": "off",
        "app/features": "off",
        "app/unused": "off",
        "no-debugger": "error",
      },
      overrides: [
        { files: ["pages/*.ts"], rules: { "app/register": "warn" } },
        { files: ["app.ts"], rules: { "app/register": "error" } },
        { files: [reporter], rules: { "app/features": "warn" } },
        { files: [declaration], rules: { "app/unused": "warn" } },
      ],
    }),
    "factory.ts": "export function page() {}",
    "pages/home.ts": 'import {page} from "../factory.js"; export const home = page();',
    "pages/extra.ts": 'import {page} from "../factory.js"; export const extra = page();',
    "app.ts": 'import {home} from "./pages/home.js"; export const routes = [home, home];',
    [reporter]: 'import type {Fee} from "../../bridge.js";',
    "bridge.ts": 'export type {Fee} from "./features/tax/api.js";',
    "features/tax/api.ts": "export type Fee = number;",
    "features/tax/use.ts": 'import {price} from "../shop/api.js";',
    "features/shop/api.ts": "export const price = 1;",
    "features/shop/other.ts": "export {};",
    [declaration]: "export const log = 1;",
    "tests/log.ts": 'import {log} from "../features/support/log.js";',
    "unrelated.ts": "debugger;",
  };
  const scope = ["app.ts", "features/shop/other.ts", "tests/log.ts"];
  const options = {
    files,
    scope,
    dependencies: ["oxlint"],
  };
  const full = runLint(oxlint(), {
    ...options,
    files: {
      ...files,
      "plugin.ts": plugin("unbounded"),
      ".oxlintrc.json": files[".oxlintrc.json"].replace(
        '"app/features":"off"',
        '"app/features":"off","app/opaque":"error"',
      ),
    },
  });
  const fast = runLint(oxlint(), {
    ...options,
    files: { ...files, "plugin.ts": plugin("unbounded") },
  });
  const findings = (input: typeof fast) =>
    input.findings.toSorted((a, b) => a.at.file.localeCompare(b.at.file));
  assert.ok(full.checked > fast.checked);
  assert.equal(fast.checked, 6);
  assert.equal(fast.failed, true);
  assert.deepEqual(findings(fast), findings(full));
  assert.deepEqual(
    findings(fast).map(({ at, severity }) => [at.file, severity]),
    [
      ["app.ts", "error"],
      [reporter, "warning"],
      [declaration, "warning"],
      ["pages/extra.ts", "warning"],
    ],
  );
});

await test("extended JSONC plugins share only the requested index and keep independent loaders", () => {
  const sdk = new URL("../plugin.ts", import.meta.url).href;
  const report = runLint(
    oxlint(
      {
        "audit/check": { guideline: "Check the public API first." },
      },
      { reviewWarnings: ["audit/check"], denyWarnings: true },
    ),
    {
      scope: ["src/view.ts"],
      dependencies: ["oxlint"],
      files: {
        ".oxlintrc.jsonc": `{ // Resolve plugins relative to their declaring config.
        "extends":["./config/base.json",],
      }`,
        "config/base.json": JSON.stringify({
          jsPlugins: ["./shared.ts", "./audit.ts"],
          rules: { "audit/check": "warn", "shop/direct": "error" },
        }),
        "config/shared.ts": plugin("imports"),
        "config/audit.ts": `
        import {definePlugin, defineRules, onProject} from "${sdk}";
        export default definePlugin({
          name:"eslint-plugin-audit",
          project() {
            return { files: new Set(["src/view.ts"]), selected: new Set(["src/view.ts"]), modules: new Map() };
          },
          rules:defineRules({
            check:{
              guideline:"Check this.",
              rule:onProject(({project}) => [{
                at:{file:"src/view.ts",line:1,column:1},
                message:"Independent files: " + project.files.size,
              }]),
            },
          }),
        });`,
        "src/view.ts": "export {};",
        "src/other.ts": "export {};",
      },
    },
  );
  assert.equal(report.failed, false);
  assert.equal(report.checked, 1);
  assert.deepEqual(
    report.findings.map(({ rule, message, guideline, review }) => ({
      rule,
      message,
      guideline,
      review,
    })),
    [
      {
        rule: "audit/check",
        message: "Independent files: 1",
        guideline: "Check the public API first.",
        review: true,
      },
    ],
  );
});

await test("incompatible plugin sources cannot silently share the first index", () => {
  assert.throws(
    () =>
      runLint(oxlint(), {
        files: {
          ".oxlintrc.json": JSON.stringify({
            jsPlugins: ["./shop.ts", "./app.ts"],
            rules: { "shop/direct": "error", "app/register": "error" },
          }),
          "shop.ts": plugin("imports"),
          "app.ts": plugin("architecture"),
        },
      }),
    /same sources.*shop.*include.*app.*importsOnly/,
  );
});

await test("disabled rules leave the active plugin's source selection and reporting scope alone", () => {
  const report = runLint(oxlint(), {
    dependencies: ["oxlint"],
    scope: [target],
    files: {
      ".oxlintrc.json": JSON.stringify({
        jsPlugins: ["./shop.ts", "./app.ts"],
        rules: { "shop/direct": "error", "app/register": "off" },
      }),
      "shop.ts": plugin("imports"),
      "app.ts": plugin("architecture"),
      [caller]: 'import "../store/private.ts";',
      [target]: "export {};",
      "fixtures/broken.ts": "const = ;",
    },
  });
  assert.deepEqual(
    report.findings.map((issue) => issue.rule),
    ["shop/direct"],
  );
  assert.equal(report.configWarnings, undefined);
  assert.equal(report.checked, 2);
});
