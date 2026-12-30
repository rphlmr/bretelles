import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { nativeFixture } from "../../test/helpers/native.ts";
import { bun } from "./bun.ts";

const file = "src/demo.js";
const guidance = { guideline: "Pass an object." };
const shell = { skip: process.platform === "win32" && "The stub is a POSIX executable." };

await test("Bun only canonicalizes ESLint aliases in the Oxlint flavor", () => {
  const rules = { "max-params": guidance, "eslint/max-params": guidance };
  assert.throws(() => bun(rules, { flavor: "oxlint" }), /Duplicate Bun/);
  assert.equal(bun(rules, { flavor: "eslint" }).guidance?.length, 2);
});

await test("Bun refuses an older runtime before it can invoke a project script", shell, () => {
  using app = nativeFixture({ program: "bun", version: "1.4.3", output: [] });
  assert.throws(() => bun({}).run({ root: app.root, scope: [] }), /Bun 1.5 or later. Found 1.4.3/);
  assert.equal(existsSync(join(app.root, "arguments")), false);
});

for (const flavor of ["eslint", "oxlint"] as const) {
  await test(
    `Bun reads the ${flavor} format and disables installation and script fallback`,
    shell,
    () => {
      const message = "Too many parameters.";
      const output =
        flavor === "eslint"
          ? [{ filePath: file, messages: [{ ruleId: "max-params", message, severity: 1 }] }]
          : {
              number_of_files: 1,
              diagnostics: [
                {
                  filename: file,
                  code: "eslint(max-params)",
                  message,
                  severity: "warning",
                  labels: [{ span: { offset: 0, line: 1, column: 1 } }],
                },
              ],
            };
      using app = nativeFixture({ program: "bun", output, status: 1, inventory: [file] });
      const result = bun({ "max-params": guidance }, { flavor, denyWarnings: true }).run({
        root: app.root,
        scope: [file],
      });
      assert.deepEqual(result.checkedFiles, [file]);
      assert.deepEqual(app.args(), [
        "--no-install",
        "lint",
        "--no-script",
        `--flavor=${flavor}`,
        "--format=json",
        "--max-warnings=0",
        join(app.root, file),
      ]);
      assert.equal(result.failed, true);
      assert.deepEqual(
        result.findings.map((f) => [f.linter, f.rule, f.message, f.guideline, f.severity]),
        [["bun", "max-params", message, guidance.guideline, "warning"]],
      );
    },
  );
}
