import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { nativeFixture } from "../../test/helpers/native.ts";
import { eslint } from "./eslint.ts";

const file = "src/demo.js";
const warning = {
  ruleId: "max-params",
  severity: 1,
  message: "Expected at most 2.",
  line: 2,
  column: 5,
};

await test("ESLint forwards native TS and warning flags, preserving rule and file-level messages", () => {
  const parser = { ruleId: null, severity: 2, message: "Invalid input.", fatal: true };
  using app = nativeFixture({
    program: "eslint",
    output: [
      { filePath: file, messages: [warning, parser] },
      { filePath: "src/clean.js", messages: [] },
    ],
    status: 1,
  });
  const result = eslint(
    { "max-params": { guideline: "Pass an object." } },
    { nativeTypeScript: true, denyWarnings: true },
  ).run({ root: app.root, scope: [file, "src/clean.js"] });
  assert.deepEqual(app.args(), [
    "--format",
    "json",
    "--flag",
    "unstable_native_nodejs_ts_config",
    "--max-warnings",
    "0",
    join(app.root, file),
    join(app.root, "src/clean.js"),
  ]);
  assert.equal(result.checked, 2);
  assert.equal(result.failed, true);
  assert.deepEqual(result.findings, [
    {
      linter: "eslint",
      rule: "max-params",
      at: { file, line: 2, column: 5 },
      severity: "warning",
      message: warning.message,
      guideline: "Pass an object.",
      original: warning,
    },
    {
      linter: "eslint",
      rule: "eslint",
      at: { file, line: 1, column: 1 },
      severity: "error",
      message: parser.message,
      original: parser,
    },
  ]);
});

await test("ESLint rejects broken severities and paths outside the checkout", () => {
  for (const [filePath, severity] of [
    [file, 3],
    ["../outside.js", 1],
  ] as const) {
    using app = nativeFixture({
      program: "eslint",
      output: [{ filePath, messages: [{ ...warning, severity }] }],
    });
    assert.throws(
      () => eslint({}).run({ root: app.root, scope: [] }),
      severity === 3 ? /severity/ : /outside the project/,
    );
  }
});
