import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bunTests, success } from "../helpers/consumer.mjs";

export function registerActivationTests({ fixture, cli, command }) {
  test("review guidance requires a known warning level across the selected files", () => {
    const id = "no-debugger";
    using app = fixture({
      "bretelles.config.ts": `import {oxlint} from "bretelles/oxlint";
        export default {linters:[oxlint({"no-debugger":{guideline:"Check the debugging workflow."},"no-console":{guideline:"Use the logger."}},{denyWarnings:true,reviewWarnings:["no-debugger"]})]};`,
      ".oxlintrc.json": JSON.stringify({
        categories: { correctness: "off" },
        rules: { [id]: "warn", "no-console": "warn" },
        overrides: [
          { files: ["infra/**"], rules: { [id]: "error" } },
          { files: ["tests/**"], rules: { [id]: "off" } },
          { files: ["legacy/[a-z]*.js"], rules: { [id]: "error" } },
        ],
      }),
      "src/view.js": "debugger;",
      "infra/start.js": "debugger;",
      "tests/view.js": "debugger;",
      "legacy/view.js": "export {};",
    });
    const lookup = (...args) => JSON.parse(success(cli(app.root, args))).rules;
    const entry = (...args) => lookup(...args).find(({ name }) => name === "oxlint/no-debugger");
    const file = (path) => entry("rules", "--file", path);
    assert.ok(lookup("rules").every((rule) => !("review" in rule)));
    assert.equal(file("src/view.js").review, true);
    assert.equal(
      lookup("rules", "--file", "src/view.js").find(({ name }) => name === "oxlint/no-console")
        .review,
      undefined,
    );

    for (const path of ["infra/start.js", "tests/view.js", "legacy/view.js"])
      assert.ok(!("review" in file(path)));

    const text = (...args) => success(command({ root: app.root, args: ["rules", ...args] }));
    const compact = text("--file", "tests/view.js");
    assert.match(compact, /oxlint\/no-console \[warning\]/);
    assert.doesNotMatch(compact, /oxlint\/no-debugger/);
    assert.match(compact, /1 disabled rule.*--details/);
    assert.match(text("--file", "legacy/view.js"), /oxlint\/no-debugger \[unknown\]/);

    for (const option of ["--details", "oxlint/no-debugger"])
      assert.match(text("--file", "tests/view.js", option), /oxlint\/no-debugger \[disabled\]/);

    assert.equal(file("tests/view.js").status, "disabled");
    assert.equal(entry("discover", "src", "tests").review, true);

    for (const dir of ["infra", "legacy"]) {
      const rule = entry("discover", "src", dir);
      assert.equal(rule.status, "enabled");
      assert.equal(rule.severity, undefined);
      assert.ok(!("review" in rule));
    }
  });

  for (const host of ["oxlint", "bun"]) {
    test(
      `${host} leaves ambiguous brace and character overrides to native lint`,
      host === "bun" ? bunTests() : {},
      () => {
        const file = "src/views/misc/app.js";
        const unicode = "src/界.js";
        const ambiguous = ["{src/**,packages/**}"];
        const rules = {
          "no-debugger": "error",
          "no-alert": "error",
          "no-console": "error",
          "no-eval": "error",
          "no-var": "error",
        };
        const guidance = Object.fromEntries(
          Object.keys(rules).map((id) => [id, { guideline: "Check the override." }]),
        );
        using app = fixture({
          "bretelles.config.mts": `import {${host}} from "bretelles/${host}";
            export default {linters:[${host}(${JSON.stringify(guidance)})]};`,
          ".oxlintrc.json": JSON.stringify({
            categories: { correctness: "off" },
            rules,
            overrides: [
              { files: ambiguous, rules: { "no-debugger": "off" } },
              { files: ["src/**"], excludeFiles: ambiguous, rules: { "no-alert": "off" } },
              { files: ["{src,packages}/**/*.{js,ts}"], rules: { "no-console": "off" } },
              { files: ["src/?.js"], rules: { "no-eval": "off" } },
              { files: ["src/views/misc/{app}.js"], rules: { "no-var": "off" } },
            ],
          }),
          [file]: "debugger; alert('test'); console.log(0);",
          [unicode]: "export {};",
        });
        const statuses = (path) =>
          Object.fromEntries(
            JSON.parse(success(cli(app.root, ["rules", "--file", path]))).rules.map(
              ({ name, status }) => [name.split("/").at(-1), status],
            ),
          );
        const lookup = statuses(file);
        assert.equal(lookup["no-debugger"], "unknown");
        assert.equal(lookup["no-alert"], "unknown");
        assert.equal(lookup["no-console"], "disabled");
        assert.equal(lookup["no-var"], "unknown");
        const other = statuses(unicode);
        assert.equal(other["no-eval"], "unknown");
        assert.equal(other["no-var"], "enabled");
        const report = JSON.parse(success(cli(app.root, ["discover", file])));
        assert.deepEqual(
          report.issues.map(({ rule }) => rule),
          [host === "oxlint" ? "no-debugger" : "no-alert"],
        );
      },
    );

    test(
      `${host} skips excluded override paths without dropping them from native coverage`,
      host === "bun" ? bunTests() : {},
      () => {
        const active = "src/views/cart.js";
        const excluded = "src/views/test/cart.js";
        const target = "src/server/db.js";
        const id = "policy/no-raw-db";
        using app = fixture({
          "bretelles.config.ts": `import {${host}} from "bretelles/${host}";
          export default {linters:[${host}({"no-debugger":{guideline:"Remove breakpoints."}},{denyWarnings:true,reviewWarnings:["${id}"]})]};`,
          ".oxlintrc.json": JSON.stringify({
            categories: { correctness: "off" },
            jsPlugins: [{ name: "policy", specifier: "@acme/eslint-plugin-guard" }],
            rules: { [id]: "off", "no-debugger": "error" },
            overrides: [
              {
                files: ["src/**"],
                excludeFiles: ["src/views/test/**"],
                rules: { [id]: "warn", "no-debugger": "off" },
              },
            ],
          }),
          [active]: 'import "../server/db.js"; debugger;',
          [excluded]: 'import "../../server/db.js"; debugger;',
          [target]: "export {};",
        });

        for (const file of [active, excluded]) {
          const { rules } = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
          const setting = (key) => rules.find(({ name }) => name === `${host}/${key}`);
          assert.equal(setting(id).review, file === active ? true : undefined);
          assert.equal(setting(id).status, file === active ? "enabled" : "disabled");
          assert.equal(setting("no-debugger").status, file === active ? "disabled" : "enabled");
        }

        const report = JSON.parse(success(cli(app.root, ["discover", excluded])));
        assert.equal(report.rules.find(({ name }) => name === `${host}/${id}`).status, "disabled");
        assert.deepEqual(
          report.issues.map(({ rule }) => rule),
          ["no-debugger"],
        );
        const result = JSON.parse(success(cli(app.root, ["check", target])));
        assert.deepEqual(
          result.reviews.map(({ at }) => at.file),
          [active],
        );
        assert.deepEqual(result.issues, []);
      },
    );
  }

  test("Bun auto resolves native review IDs without a separate linter config", bunTests(), () => {
    const file = "src/adapter.js";
    const id = "eslint/no-debugger";
    using app = fixture({
      "package.json": '{"type":"module","private":true,"devDependencies":{"oxlint":"1.98.0"}}',
      "bretelles.config.ts": `import {bun} from "bretelles/bun";
        export default {linters:[bun({"${id}":{guideline:"Remove breakpoints."},"react-hooks/rules-of-hooks":{guideline:"Check hook usage."}},{denyWarnings:true,reviewWarnings:["${id}"]})]};`,
      [file]: "debugger;",
    });

    for (const toml of [false, true]) {
      if (toml)
        writeFileSync(
          join(app.root, "bunfig.toml"),
          '[lint.rules]\n"eslint/no-debugger"="warn"\n"react-hooks/rules-of-hooks"="warn"\n',
        );

      const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
      const entry = lookup.rules.find(({ name }) => name === `bun/${id}`);
      assert.deepEqual([entry.status, entry.severity], ["enabled", "warning"]);
      assert.equal(
        lookup.rules.find(({ name }) => name === "bun/react-hooks/rules-of-hooks").status,
        "disabled",
      );
      const result = JSON.parse(success(cli(app.root, ["check", file])));
      assert.deepEqual(
        result.reviews.map(({ rule }) => rule),
        [id],
      );
      assert.deepEqual(result.warnings, []);
      assert.ok(!result.configWarnings?.some(({ message }) => message.includes(id)));
    }
  });

  for (const host of ["oxlint", "bun"]) {
    test(
      `${host} blocks an implicit Oxlint parent before native discovery`,
      host === "bun" ? bunTests() : {},
      () => {
        const file = "src/app.js";
        using app = fixture({
          "oxlint.config.ts":
            'import {writeFileSync} from "node:fs"; writeFileSync(new URL("./outside",import.meta.url),"loaded"); export default {};',
          "work/bretelles.config.ts": `import {${host}} from "bretelles/${host}"; export default {linters:[${host}()]};`,
          "work/eslint.config.mjs": 'export default [{rules:{"no-debugger":"error"}}];',
          "work/src/.oxlintrc.json": "{}",
          [`work/${file}`]: "debugger;",
        });
        const root = join(app.root, "work");

        for (const args of [["rules", "--file", file], ["check", file], ["discover"]]) {
          const result = cli(root, args);
          assert.equal(result.status, 2, result.stderr + result.stdout);
          assert.match(result.stderr, /oxlint\.config\.ts.*outside.*checkout/i);
          assert.equal(existsSync(join(app.root, "outside")), false);
        }

        if (host === "bun") {
          writeFileSync(join(root, "bunfig.toml"), '[lint]\nflavor="eslint"\n');
          const result = cli(root, ["check", file]);
          assert.equal(result.status, 1, result.stderr + result.stdout);
          assert.equal(JSON.parse(result.stdout).issues[0]?.rule, "no-debugger");
          assert.equal(existsSync(join(app.root, "outside")), false);
        }
      },
    );
  }

  test(
    "Bun refuses undiscovered parent lint settings and honors local boundaries",
    bunTests(),
    () => {
      const file = "app.js";
      using app = fixture({
        "bunfig.toml": '[lint.rules]\n"no-debugger"="off"\n',
        "work/bretelles.config.ts":
          'import {bun} from "bretelles/bun"; export default {linters:[bun()]};',
        "work/.oxlintrc.json": '{"rules":{"no-debugger":"error"}}',
        [`work/${file}`]: "debugger;",
      });
      const root = join(app.root, "work");
      const refused = cli(root, ["check", file]);
      assert.equal(refused.status, 2, refused.stderr + refused.stdout);
      assert.match(refused.stderr, /bunfig\.toml.*outside.*checkout/i);

      for (const [name, text] of [
        ["../bunfig.toml", "[test]"],
        ["bunfig.toml", "[lint]"],
        ["../bunfig.toml", '[lint.rules]\n"no-debugger"="off"\n'],
      ]) {
        writeFileSync(join(root, name), text);
        const result = cli(root, ["check", file]);
        assert.equal(result.status, 1, result.stderr + result.stdout);
        assert.equal(JSON.parse(result.stdout).issues[0]?.rule, "no-debugger");
      }
    },
  );

  test(
    "Bun recognizes legacy parent ESLint settings before loading a nested package",
    bunTests(),
    () => {
      using app = fixture({
        "package.json": '{"private":true,"eslintConfig":{"rules":{"no-debugger":"off"}}}',
        "work/bretelles.config.ts":
          'import {bun} from "bretelles/bun"; export default {linters:[bun()]};',
        "work/app.js": "debugger;",
      });
      const root = join(app.root, "work");
      const check = () => cli(root, ["check", "app.js"]);
      assert.match(check().stderr, /package\.json.*outside.*checkout/i);
      writeFileSync(join(app.root, ".eslintrc.cjs"), 'throw new Error("external config executed")');
      assert.match(check().stderr, /\.eslintrc\.cjs.*outside.*checkout/i);
      writeFileSync(join(root, ".eslintrc.json"), "{}");
      assert.match(check().stderr, /flat config/i);
      writeFileSync(
        join(root, "eslint.config.mjs"),
        'export default [{rules:{"no-debugger":"error"}}];',
      );
      assert.equal(JSON.parse(check().stdout).issues[0]?.rule, "no-debugger");
    },
  );

  test(
    "Bun respects native plugin activation in individual overrides and bunfig.toml",
    bunTests(),
    () => {
      const file = "src/App.jsx";
      const id = "react-hooks/rules-of-hooks";
      using app = fixture({
        "bretelles.config.ts": `import {bun} from "bretelles/bun"; export default {linters:[bun({"${id}":{guideline:"Check hook usage."}})]};`,
        ".oxlintrc.json": JSON.stringify({
          categories: { correctness: "off" },
          plugins: [],
          overrides: [
            { files: ["*.jsx"], plugins: ["react"], rules: { [id]: "warn" } },
            { files: ["*.jsx"], rules: { [id]: "error" } },
          ],
        }),
        [file]:
          'import React from "react";export function App(){ if (flag) React.useEffect(() => {}, []);return null; }',
      });

      for (const [toml, severity] of [
        ["[lint]", "warning"],
        [
          '[lint]\nplugins=["react-hooks"]\n[lint.rules]\n"react-hooks/rules-of-hooks"="error"',
          "error",
        ],
      ]) {
        writeFileSync(join(app.root, "bunfig.toml"), toml);
        const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
        assert.equal(lookup.rules.find(({ name }) => name === `bun/${id}`)?.severity, severity);
        const result = cli(app.root, ["check", file]);
        assert.equal(result.status, severity === "error" ? 1 : 0, result.stderr + result.stdout);
        const { issues, warnings } = JSON.parse(result.stdout);
        assert.deepEqual(
          [...issues, ...warnings].map((item) => [item.rule, item.severity]),
          [[id, severity]],
        );
      }
    },
  );

  for (const host of ["oxlint", "bun"]) {
    test(
      `${host} distinguishes configured TypeScript rules from rules that require types`,
      host === "bun" ? bunTests() : {},
      () => {
        const id = "@typescript-eslint/no-floating-promises";
        const regular = "typescript/no-explicit-any";
        const file = "src/page.ts";
        const native = {
          categories: { correctness: "off" },
          plugins: ["typescript"],
          rules: { [id]: "error", [regular]: "warn" },
        };
        using app = fixture({
          "bretelles.config.ts": `import {${host}} from "bretelles/${host}"; export default {linters:[${host}({"${id}":{guideline:"Handle promises."},"${regular}":{guideline:"Use unknown."}})]};`,
          ".oxlintrc.json": JSON.stringify({ options: { typeAware: false } }),
          "src/.oxlintrc.json": JSON.stringify(native),
          "tsconfig.json": "{}",
          [file]: "async function run(){return 1;} run();",
          "src/other.ts": "export {};",
        });

        for (const args of [
          ["rules", "--file", file],
          ["discover", "src"],
        ]) {
          const result = JSON.parse(success(cli(app.root, args)));
          const entry = (name) => result.rules.find((item) => item.name === `${host}/${name}`);
          assert.equal(entry(id).status, "disabled");
          assert.equal(entry(id).severity, undefined);
          assert.equal(entry(regular).severity, "warning");

          if (result.issues) assert.deepEqual(result.issues, []);
        }

        writeFileSync(
          join(app.root, ".oxlintrc.json"),
          JSON.stringify({ options: { typeAware: true } }),
        );
        const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
        assert.equal(lookup.rules.find(({ name }) => name === `${host}/${id}`)?.severity, "error");

        if (host === "bun") {
          const result = cli(app.root, ["check", file]);
          assert.equal(result.status, 1, result.stderr + result.stdout);
          assert.deepEqual(
            JSON.parse(result.stdout).issues.map(({ rule }) => rule),
            [id],
          );
        }
      },
    );
  }

  test("Bun ESLint can skip a typed rule for just part of a flat config", bunTests(), () => {
    const id = "@typescript-eslint/no-floating-promises";
    const file = "src/page.ts";
    using app = fixture({
      "bretelles.config.ts": `import {bun} from "bretelles/bun"; export default {linters:[bun({"${id}":{guideline:"Handle promises."}},{flavor:"eslint"})]};`,
      "eslint.config.mjs": `export default [
        {files:["**/*.ts"],plugins:{"@typescript-eslint":{}}, rules:{"${id}":"error"}},
        {files:["**/other.ts"],languageOptions:{parserOptions:{projectService:true}}},
      ];`,
      "tsconfig.json": "{}",
      [file]: "async function run(){return 1;} run();",
      "src/other.ts": "export {};",
    });
    const lookup = (...args) =>
      JSON.parse(success(cli(app.root, args))).rules.find(({ name }) => name === `bun/${id}`);
    assert.equal(lookup("rules", "--file", file).status, "disabled");
    assert.equal(lookup("rules", "--file", "src/other.ts").severity, "error");
    const mixed = lookup("discover", "src");
    assert.equal(mixed.status, "enabled");
    assert.equal(mixed.severity, undefined);
    const skipped = JSON.parse(success(cli(app.root, ["check", file])));
    assert.ok(skipped.configWarnings.some(({ message }) => message.includes("type information")));
  });
}
