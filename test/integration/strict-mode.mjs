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

  test("strict guidance follows the checked JavaScript and TypeScript files", () => {
    const file = "src/view.vue";
    using app = fixture({
      "bretelles.config.ts":
        'import {eslint} from "bretelles/eslint"; export default {linters:[eslint()]};',
      "eslint.config.mjs":
        'export default [{files:["**/*.vue","**/*.js"],rules:{"no-debugger":"error"}}];',
      [file]: "/* eslint-disable no-debugger */ debugger;",
      "src/app.js": "export {};",
    });

    for (const [command, expected] of [
      [["rules", "--file", file], "disabled"],
      [["discover", file], "disabled"],
      [["discover", "src"], "enabled"],
    ]) {
      const { rules } = JSON.parse(success(cli(app.root, command)));
      const strict = rules.find(({ name }) => name === "bretelles/no-lint-disable");
      assert.equal(strict.status, expected);
      assert.equal(strict.severity, expected === "enabled" ? "error" : undefined);
    }

    success(cli(app.root, ["check", file]));
  });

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
    test(`${host} detects adjacent block and line directives with and without a shared index`, () => {
      const target = "src/server/db.js";
      const caller = "src/views/cart.js";
      const code = 'import "../server/db.js";';
      const config = `import {${host}} from "bretelles/${host}"; export default {linters:[${host}()]};`;
      using indexed = fixture({
        ...configs[host],
        "bretelles.config.ts": config,
        [target]: "export const db = {};",
        [caller]: `/* generated */// eslint-disable-next-line p/no-raw-db\n${code}`,
      });
      assert.deepEqual(issues(indexed.root, [target]), [["bretelles/no-lint-disable", caller, 1]]);
      using plain = fixture({
        "bretelles.config.ts": config,
        ...(host === "eslint"
          ? { "eslint.config.mjs": 'export default [{rules:{"no-debugger":"error"}}];' }
          : { ".oxlintrc.json": JSON.stringify({ rules: { "no-debugger": "error" } }) }),
        [caller]: "/* generated *//* eslint-disable no-debugger */\ndebugger;",
      });
      assert.deepEqual(issues(plain.root, [caller]), [["bretelles/no-lint-disable", caller, 1]]);
    });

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

  for (const host of ["oxlint", "bun"]) {
    test(
      `${host} follows Oxlint directive syntax and keeps visible reports intact`,
      host === "bun" ? bunTests() : {},
      () => {
        const target = "src/server/db.js";
        const code = 'import "../server/db.js";';
        using app = fixture({
          ...configs.oxlint,
          "bretelles.config.ts": `import {${host}} from "bretelles/${host}"; export default {linters:[${host}()]};`,
          [target]: "export const db = {};",
          "src/views/first.js": `// oxlint-disable-next-line p/no-raw-db no-debugger\n${code}`,
          "src/views/last.js": `// eslint-disable-next-line no-debugger p/no-raw-db--why\u2028\n${code}`,
          "src/views/after.js": `/* oxlint-disable-next-line p/no-raw-db */ ${code}`,
          "src/views/other.js": `// oxlint-disable-next-line no-debugger -- p/no-raw-db\u2028${code}`,
          "src/views/active.js": `/* oxlint-disable */\n/* oxlint-disable p/no-raw-db */\n/* oxlint-enable p/no-raw-db */\n${code}`,
        });
        const result = cli(app.root, ["check", target]);
        assert.equal(result.status, 1, result.stderr + result.stdout);
        const { issues: items } = JSON.parse(result.stdout);
        assert.deepEqual(
          items
            .filter(({ rule }) => rule === "bretelles/no-lint-disable")
            .map(({ at }) => [at.file, at.line])
            .toSorted(),
          [
            ["src/views/active.js", 1],
            ["src/views/after.js", 1],
            ["src/views/first.js", 1],
            ["src/views/last.js", 1],
          ],
        );
        const visible = items.filter(({ rule }) => rule === "p/no-raw-db");
        assert.equal(visible.length, 1);
        assert.equal(visible[0].at.file, "src/views/other.js");
        assert.doesNotMatch(visible[0].original.message, /[a-f0-9]{8}-[a-f0-9]{4}-/);
      },
    );
  }

  test("an ESLint suppression file does not turn unrelated inline comments into incoming directives", () => {
    const caller = "src/views/cart.js";
    const target = "src/server/db.js";
    using app = fixture({
      ...configs.eslint,
      "bretelles.config.ts":
        'import {eslint} from "bretelles/eslint"; export default {linters:[eslint()]};',
      "eslint-suppressions.json": JSON.stringify({ [caller]: { "p/no-raw-db": { count: 1 } } }),
      [caller]: '// eslint-disable-next-line no-console\nimport "../server/db.js";',
      [target]: "export const db = {};",
    });
    assert.deepEqual(JSON.parse(success(cli(app.root, ["check", target]))).issues, []);
  });
}
