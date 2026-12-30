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

export function registerStrictTests({ fixture, cli, installed, eslint, runLint }) {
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
      const strict = rules.find(({ name }) => name === "bretelles/no-inline-config");
      assert.equal(strict.status, expected);
      assert.equal(strict.severity, expected === "enabled" ? "error" : undefined);
    }

    // ESLint ignores its directives even where Bretelles cannot parse comments.
    assert.deepEqual(issues(app.root, [file]), [["no-debugger", file, 1]]);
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
      assert.deepEqual(issues(app.root), [
        ["bretelles/no-inline-config", file, 1],
        ["no-debugger", file, 3],
        ["no-console", file, 3],
      ]);
    }

    writeFileSync(
      join(app.root, file),
      '/* eslint no-magic-numbers: ["error", {ignore:[0]}] -- 0 is valid */\nexport const x = 0;',
    );
    assert.deepEqual(issues(app.root, [file]), [["bretelles/no-inline-config", file, 1]]);
  });

  for (const host of ["eslint", "bun"]) {
    const config =
      host === "eslint"
        ? 'import {eslint} from "bretelles/eslint"; export default {linters:[eslint()]};'
        : 'import {bun} from "bretelles/bun"; export default {linters:[bun({}, {flavor:"eslint"})]};';

    test(
      `${host} keeps project warnings and flags only directives targeting incoming violations`,
      host === "bun" ? bunTests() : {},
      () => {
        const target = "src/server/db.js";
        const caller = "src/views/cart.js";
        const code = 'import "../server/db.js";';
        const off = '/* eslint "p/no-raw-db": 0 */';
        using app = fixture({
          "bretelles.config.ts": config,
          "eslint.config.mjs": `import p from "@acme/eslint-plugin-guard";
          export default [
            {ignores:["src/views/ignored.js"]},
            {plugins:{p},rules:{"p/no-raw-db":"warn"}},
            {files:["src/views/exempt.js"],rules:{"p/no-raw-db":"off"}},
          ];`,
          [target]: "export const db = {};",
          [caller]: `// Header\n${off}\n// eslint-disable-next-line p/no-raw-db\n${code}`,
          "src/views/list.js": `/* eslint no-alert: 0\n "p/no-raw-db": ["off"] -- legacy */\n${code}\n${code}`,
          "src/views/other.js": `${off}\nimport "../server/other.js";`,
          "src/server/other.js": "export const other = {};",
          "src/views/ignored.js": `${off}\n${code}`,
          "src/views/mixed.js": `/* eslint-disable p/no-raw-db */\n/* oxlint-enable p/no-raw-db */\n${code}`,
          "src/views/unrelated.js": `// eslint-disable-next-line, no-alert\n${code}`,
          "src/views/exempt.js": `${off}\n${code}`,
          "src/loaders/cart.js": `${off}\n${code}`,
        });
        const result = cli(app.root, ["check", target]);
        assert.equal(result.status, 1, result.stderr + result.stdout);
        const data = JSON.parse(result.stdout);
        assert.deepEqual(data.issues.map(({ rule, at }) => [rule, at.file, at.line]).toSorted(), [
          ["bretelles/no-inline-config", caller, 2],
          ["bretelles/no-inline-config", caller, 3],
          ["bretelles/no-inline-config", "src/views/list.js", 1],
          ["bretelles/no-inline-config", "src/views/mixed.js", 1],
        ]);
        assert.deepEqual(data.warnings.map(({ rule, at }) => [rule, at.file, at.line]).toSorted(), [
          ["p/no-raw-db", caller, 4],
          ["p/no-raw-db", "src/views/list.js", 3],
          ["p/no-raw-db", "src/views/list.js", 4],
          ["p/no-raw-db", "src/views/mixed.js", 3],
          ["p/no-raw-db", "src/views/unrelated.js", 2],
        ]);
      },
    );

    test(
      `${host} uses the configured priority and file overrides even with inline activations`,
      host === "bun" ? bunTests() : {},
      () => {
        const target = "src/server/db.js";
        using app = fixture({
          "bretelles.config.ts": config,
          "eslint.config.mjs": `import {definePlugin, defineRules, firstMatchingImport, noImports} from "bretelles/plugin";
          const entry = {guideline:"Use the loader.", rule:noImports({from:"src/views/**",to:"src/server/**"})};
          const p = definePlugin({name:"guard",sources:{},rules:firstMatchingImport(defineRules({priority:entry,db:entry}))});
          export default [
            {plugins:{p},rules:{"p/priority":"off","p/db":"error"}},
            {files:["other/**"],plugins:{other:p}},
            {files:["src/views/fixed.js"],linterOptions:{noInlineConfig:true},rules:{"p/priority":"error"}},
          ];`,
          [target]: "export const db = {};",
          "src/views/cart.js":
            '/* eslint "p/priority": "warn", "p/db": 0 */\nimport "../server/db.js";',
          "src/views/list.js":
            '/* eslint "other/priority": "error", "p/db": 0 */\nimport "../server/db.js";',
          "src/views/invalid.js":
            '/* eslint "p/priority": ["warn",{}] */\n/* eslint "p/db": 0 */\nimport "../server/db.js";',
          "src/views/fixed.js":
            '/* eslint "other/priority": "warn", "p/db": 0 */\nimport "../server/db.js";',
        });
        const result = cli(app.root, ["check", target]);
        assert.equal(result.status, 1, result.stderr + result.stdout);
        const { issues: errors, warnings } = JSON.parse(result.stdout);
        assert.deepEqual(warnings, []);
        assert.deepEqual(errors.map(({ rule, at }) => [rule, at.file, at.line]).toSorted(), [
          ["bretelles/no-inline-config", "src/views/cart.js", 1],
          ["bretelles/no-inline-config", "src/views/invalid.js", 2],
          ["bretelles/no-inline-config", "src/views/list.js", 1],
          ["p/db", "src/views/cart.js", 2],
          ["p/db", "src/views/invalid.js", 3],
          ["p/db", "src/views/list.js", 2],
          ["p/priority", "src/views/fixed.js", 2],
        ]);
      },
    );
  }

  test("inline settings in a reporter preserve strict opt-out and direct SDK coverage", () => {
    const target = "src/server/db.js";
    const caller = "src/views/cart.js";
    const files = {
      ...configs.eslint,
      [target]: "export const db = {};",
      [caller]: '/* eslint "p/no-raw-db": "off" */\nimport "../server/db.js";',
    };
    const run = (strict) => runLint(eslint(), { ...installed, files, scope: [target], strict });
    const result = run(true);
    assert.equal(result.failed, true);
    assert.equal(result.checked, 2);
    assert.deepEqual(result.checkedFiles, [target]);
    assert.deepEqual(
      result.findings.map(({ rule, at }) => [rule, at.file]),
      [["p/no-raw-db", caller]],
    );
    assert.deepEqual(
      result.directives?.map((item) => item.at),
      [{ file: caller, line: 1, column: 1 }],
    );
    assert.equal(run(false).failed, false);
  });

  test("a prepared ESLint adapter cannot silently change the policy used to select rules", () => {
    const scope = ["src/server/db.js"];
    using project = fixture({
      "eslint.config.mjs": configs.eslint["eslint.config.mjs"].replace('"error"', '"off"'),
      "src/server/db.js": "export const db = {};",
      "src/views/cart.js": '/* eslint "p/no-raw-db": "error" */\nimport "../server/db.js";',
    });
    const input = { root: project.root, scope };
    const lint = eslint();
    const strict = lint.prepare({ ...input, mode: "check", strict: true });
    assert.equal(strict.sources, undefined);
    assert.equal(strict.run(input).failed, false);
    assert.throws(() => strict.run({ ...input, strict: false }), /Prepare the linter again/);

    const flexible = lint.prepare({ ...input, mode: "check" });
    assert.equal(flexible.run({ ...input, strict: true }).failed, false);
    assert.deepEqual(
      flexible.run(input).findings.map(({ rule }) => rule),
      ["p/no-raw-db"],
    );
  });

  for (const host of ["eslint", "oxlint"]) {
    test(`${host} scopes exceptions in the project config and rejects inline settings`, () => {
      const seed = "scripts/seed.js";
      const app = "src/app.js";
      const rules = { "no-debugger": "error" };
      const exception = { files: [seed], rules: { "no-debugger": "off" } };
      using project = fixture({
        "bretelles.config.ts": `import {${host}} from "bretelles/${host}"; export default {linters:[${host}()]};`,
        ...(host === "eslint"
          ? { "eslint.config.mjs": `export default ${JSON.stringify([{ rules }, exception])};` }
          : {
              ".oxlintrc.json": JSON.stringify({
                categories: { correctness: "off" },
                rules,
                overrides: [exception],
              }),
            }),
        [seed]: "debugger;",
        [app]: "debugger;",
      });

      assert.deepEqual(issues(project.root), [["no-debugger", app, 1]]);
      writeFileSync(
        join(project.root, seed),
        [
          "/* eslint no-debugger: 2 */",
          "/* eslint-env node */",
          "/* global first */",
          "/* globals second:readonly */",
          "/* exported main */",
          "/* eslint-enable */",
          "// oxlint-enable",
          "// global state belongs to this project",
          "// prettier-ignore",
          "/* eslint-disable-example */",
          "debugger;",
        ].join("\n"),
      );
      assert.deepEqual(
        issues(project.root, [seed]),
        Array.from({ length: 7 }, (_, index) => ["bretelles/no-inline-config", seed, index + 1]),
      );
    });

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
      assert.deepEqual(issues(indexed.root, [target]), [
        ["bretelles/no-inline-config", caller, 1],
        ...(host === "eslint" ? [["p/no-raw-db", caller, 2]] : []),
      ]);
      using plain = fixture({
        "bretelles.config.ts": config,
        ...(host === "eslint"
          ? { "eslint.config.mjs": 'export default [{rules:{"no-debugger":"error"}}];' }
          : { ".oxlintrc.json": JSON.stringify({ rules: { "no-debugger": "error" } }) }),
        [caller]: "/* generated *//* eslint-disable no-debugger */\ndebugger;",
      });
      assert.deepEqual(issues(plain.root, [caller]), [
        ["bretelles/no-inline-config", caller, 1],
        ...(host === "eslint" ? [["no-debugger", caller, 2]] : []),
      ]);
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
      const expected = [
        ["bretelles/no-inline-config", caller, 1],
        ...(host === "eslint" ? [["p/no-raw-db", caller, 2]] : []),
      ];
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
      assert.deepEqual(issues(app.root, [target]), [
        ["bretelles/no-inline-config", caller, 3],
        ["p/no-raw-db", caller, 4],
      ]);
    });
  }

  for (const host of ["oxlint", "bun"]) {
    test(
      `${host} attributes incoming directives using the inherited Oxlint options`,
      host === "bun" ? bunTests() : {},
      () => {
        const target = "src/server/db.js";
        const caller = "src/views/cart.js";
        const code = 'import "../server/db.js";';
        const base = JSON.parse(configs.oxlint[".oxlintrc.json"]);
        using app = fixture({
          "bretelles.config.ts": `import {${host}} from "bretelles/${host}"; export default {linters:[${host}()]};`,
          "base.json": JSON.stringify({ options: { respectEslintDisableDirectives: false } }),
          ".oxlintrc.json": JSON.stringify({
            ...base,
            extends: ["./base.json"],
            rules: { "p/no-raw-db": "warn" },
          }),
          [target]: "export const db = {};",
          [caller]: `/* oxlint-disable p/no-raw-db */\n/* eslint-enable p/no-raw-db */\n${code}`,
          "src/views/other.js": `// eslint-disable-next-line p/no-raw-db\n${code}`,
          "src/views/inline.js": `/* eslint "p/no-raw-db": 0 */\n${code}`,
        });
        assert.deepEqual(issues(app.root, [target]), [["bretelles/no-inline-config", caller, 1]]);
        assert.deepEqual(issues(app.root, ["src/views/other.js"]), [
          ["bretelles/no-inline-config", "src/views/other.js", 1],
        ]);
      },
    );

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
            .filter(({ rule }) => rule === "bretelles/no-inline-config")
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
        assert.equal(visible.length, host === "bun" ? 5 : 1);
        assert.ok(visible.some(({ at }) => at.file === "src/views/other.js"));

        for (const item of visible)
          assert.doesNotMatch(item.original.message, /[a-f0-9]{8}-[a-f0-9]{4}-/);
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
