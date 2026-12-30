import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import config, { bretelles } from "../../oxlint.config.ts";
import { oxlint } from "../../src/adapters/oxlint.ts";
import { createFixture, runLint } from "../../src/testing.ts";

// Load the real rules. These examples only need syntax, so no type server is required.
const fixtureConfig = JSON.stringify({
  ...config,
  jsPlugins: config.jsPlugins.map((entry) =>
    typeof entry === "string" ? join(import.meta.dirname, "../..", entry) : entry,
  ),
  options: { ...config.options, typeAware: false },
});

const [lint] = bretelles.linters;
const dependencies = ["oxlint", "@stylistic/eslint-plugin"];

function check(files: Record<string, string>) {
  const result = runLint(lint, {
    dependencies,
    files: { ".oxlintrc.json": fixtureConfig, ...files },
  });

  assert.deepEqual(result.configWarnings ?? [], []);

  return result.findings.toSorted(
    (a, b) => a.at.file.localeCompare(b.at.file) || a.at.line - b.at.line,
  );
}

await test("Oxlint requires a Zod namespace and leaves the local name to the caller", () => {
  const findings = check({
    "good.ts": 'import * as z from "zod"; export const schema = z.string();',
    "alias.ts": 'import * as schema from "zod"; export const id = schema.string();',
    "other.ts": 'import { z } from "another-package"; export const name = z;',
    "named.ts": 'import { z } from "zod"; export const name = z.string();',
    "default.ts": 'import z from "zod"; export const id = z.number();',
  });

  assert.deepEqual(
    findings.map(({ rule, at }) => [at.file, rule]),
    [
      ["default.ts", "unicorn/import-style"],
      ["named.ts", "unicorn/import-style"],
    ],
  );
  assert.match(findings[1]?.guideline ?? "", /import \* as z from "zod"/);
});

await test("Oxlint rejects both blanket and targeted suppressions", () => {
  const findings = check({
    "target.ts": "// oxlint-disable-next-line no-debugger\ndebugger;",
    "blanket.ts": "debugger; // eslint-disable-line",
    "example.ts": 'export const text = "// oxlint-disable";',
  });

  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["unicorn/no-abusive-eslint-disable", "no-warning-comments"],
  );
  assert.ok(findings.every(({ guideline }) => guideline?.includes("`overrides`")));
});

await test("the directive policy cannot silence itself, even with no native findings", () => {
  const result = runLint(lint, {
    dependencies,
    files: {
      ".oxlintrc.json": fixtureConfig,
      "example.ts": [
        'const example = "// oxlint-disable-next-line no-console";',
        "/* oxlint-disable no-warning-comments */",
        "// oxlint-disable-next-line no-debugger",
        "debugger;",
        "export { example };",
      ].join("\n"),
    },
  });
  assert.equal(result.failed, true);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(
    result.directives?.map(({ rule, at }) => [rule, at.line]),
    [
      ["bretelles/no-inline-config", 2],
      ["bretelles/no-inline-config", 3],
    ],
  );
});

await test("strict respects native exclusions and leaves TODO diagnostics alone", () => {
  const result = runLint(oxlint({}), {
    dependencies: ["oxlint"],
    files: {
      ".oxlintrc.json": JSON.stringify({
        categories: { correctness: "off" },
        ignorePatterns: ["ignored/**"],
        rules: { "no-warning-comments": "error" },
      }),
      "ignored/hidden.js": "// oxlint-disable",
      "examples.tsx": [
        'export const a = "/* eslint-disable */";',
        "export const b = `// oxlint-disable`;",
        "export const c = <span>// eslint-disable-next-line</span>;",
        "// TODO finish the migration",
        "/* eslint-enable */",
        "// oxlint-disable-next-line no-debugger",
        "export const value = 42;",
      ].join("\n"),
    },
  });
  assert.equal(result.checked, 1);
  assert.deepEqual(
    result.findings.map(({ rule, guideline }) => [rule, guideline]),
    [["no-warning-comments", undefined]],
  );
  assert.deepEqual(
    result.directives?.map(({ at }) => [at.file, at.line]),
    [
      ["examples.tsx", 5],
      ["examples.tsx", 6],
    ],
  );
});

await test("only the final return of a longer function needs a blank line", () => {
  const body = "{\n  const data = load();\n  save(data);\n  return data;\n}";
  const findings = check({
    "arrow.ts": `export const run = () => ${body};`,
    "declaration.ts": `export function run() ${body}`,
    "expression.ts": `export const run = function run() ${body};`,
    "short.ts": "export const short = () => {\n  const value = read();\n  return value;\n};",
    "nested.ts":
      "export function nested() {\n  if (ready()) {\n    open();\n    flush();\n    return done();\n  }\n}",
  });

  assert.deepEqual(
    findings.map(({ rule, at }) => [at.file, at.line, rule]),
    [
      ["arrow.ts", 4, "bretelles/final-return"],
      ["declaration.ts", 4, "bretelles/final-return"],
      ["expression.ts", 4, "bretelles/final-return"],
    ],
  );
  assert.match(findings[0]?.guideline ?? "", /more than two statements/);
});

await test("only the padding rule reports a return immediately after control flow", () => {
  const blocks = [
    "if (ready()) { work(); }",
    "for (let i = 0; i < 10; i++) { work(i); }",
    "for (const key in data) { work(key); }",
    "for (const item of data) { work(item); }",
    "while (ready()) { work(); }",
    "switch (data) { case 1: work(); break; default: break; }",
    "try { work(); } finally { close(); }",
  ];
  const files = Object.fromEntries(
    blocks.map((block, index) => [
      `example-${index}.ts`,
      `export function run() {\n  const data = read();\n  ${block}\n  return data;\n}`,
    ]),
  );
  const findings = check(files);

  assert.deepEqual(
    findings.map(({ rule, at }) => [at.file, at.line, rule]),
    Object.keys(files).flatMap((file) => [
      [file, 3, "style/padding-line-between-statements"],
      [file, 4, "style/padding-line-between-statements"],
    ]),
  );
});

await test("the fix preserves CRLF and keeps comments attached across repeated lint passes", () => {
  const input = [
    "export const run = () => {",
    "  const x = read();",
    "  save(x); // Keep with save.",
    "  /* Explain the return.",
    "",
    "     This is still one comment. */",
    "  return x;",
    "};",
    "",
  ].join("\r\n");

  using fixture = createFixture({
    dependencies,
    files: { ".oxlintrc.json": fixtureConfig, "demo.ts": input },
  });
  const expected = input.replace("  /* Explain", "\r\n  /* Explain");

  for (const flag of ["--fix", "--deny-warnings"]) {
    execFileSync(process.execPath, ["node_modules/oxlint/bin/oxlint", flag, "demo.ts"], {
      cwd: fixture.root,
    });
    assert.equal(readFileSync(join(fixture.root, "demo.ts"), "utf8"), expected);
  }
});
