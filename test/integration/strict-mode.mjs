import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bunTests, success } from "../helpers/consumer.mjs";

const configs = {
  eslint: {
    "eslint.config.mjs":
      'import p from "@acme/eslint-plugin-guard"; export default [{plugins:{p},rules:{"p/no-raw-db":"error"}}];',
  },
  oxlint: {
    ".oxlintrc.json": JSON.stringify({
      categories: { correctness: "off" },
      jsPlugins: [{ name: "p", specifier: "@acme/eslint-plugin-guard" }],
      rules: { "p/no-raw-db": "error" },
    }),
  },
};

export function registerStrictTests({ fixture, cli }) {
  function issues(root, scope = []) {
    const result = cli(root, ["check", ...scope]);
    assert.equal(result.status, 1, result.stderr + result.stdout);

    return JSON.parse(result.stdout).issues.map(({ rule, at }) => [rule, at.file, at.line]);
  }

  test("strict detects multiline ESLint settings with and without a comma", () => {
    const file = "src/app.js";
    const code = "debugger; console.log(0);";
    using app = fixture({
      "bretelles.config.ts":
        'import {eslint} from "bretelles/eslint"; export default {linters:[eslint()]};',
      "eslint.config.mjs": 'export default [{rules:{"no-debugger":"error","no-console":"error"}}];',
      [file]: code,
    });
    assert.deepEqual(
      issues(app.root).map(([rule]) => rule),
      ["no-debugger", "no-console"],
    );

    for (const separator of [",", ""]) {
      writeFileSync(
        join(app.root, file),
        `/* eslint no-debugger: 0${separator}\n   no-console: 0 */\n${code}`,
      );
      assert.deepEqual(issues(app.root), [["bretelles/no-lint-disable", file, 1]]);
    }

    writeFileSync(
      join(app.root, file),
      '/* eslint no-magic-numbers: ["error", {ignore:[0]}] -- 0 is valid */\nexport const x = 0;',
    );
    assert.deepEqual(JSON.parse(success(cli(app.root, ["check", file]))).issues, []);
  });

  for (const host of ["eslint", "oxlint"]) {
    test(`strict detects an incoming suppression when checking the imported file with ${host}`, () => {
      const target = "src/server/db.js";
      const caller = "src/views/cart.js";
      const code = 'import "../server/db.js";';
      using app = fixture({
        ...configs[host],
        "bretelles.config.ts": `import {${host}} from "bretelles/${host}"; export default {linters:[${host}()]};`,
        [target]: "export const db = {};",
        [caller]: code,
        "src/loaders/cart.js": code,
      });
      assert.deepEqual(issues(app.root, [target]), [["p/no-raw-db", caller, 1]]);
      writeFileSync(join(app.root, caller), `// eslint-disable-next-line p/no-raw-db\n${code}`);
      const expected = [["bretelles/no-lint-disable", caller, 1]];
      assert.deepEqual(issues(app.root), expected);
      assert.deepEqual(issues(app.root, [target]), expected);
    });

    test(`Bun ${host} counts only the directive hiding an incoming report`, bunTests(), () => {
      const target = "src/server/db.js";
      const caller = "src/views/cart.js";
      using app = fixture({
        ...configs[host],
        "bretelles.config.ts": `import {bun} from "bretelles/bun"; export default {linters:[bun({}, {flavor:"${host}"})]};`,
        [target]: "export const db = {};",
        [caller]: [
          "// eslint-disable-next-line no-debugger",
          "debugger;",
          "/* eslint-disable p/no-raw-db -- example */",
          'import "../server/db.js";',
        ].join("\n"),
      });
      assert.deepEqual(issues(app.root, [target]), [["bretelles/no-lint-disable", caller, 3]]);
    });
  }
}
