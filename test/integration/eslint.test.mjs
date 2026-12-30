import { checkCalls, checkImports, checkNested, checkProject } from "../helpers/plugin.mjs";
import assert from "node:assert/strict";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { config, createConsumer, success, checkJson } from "../helpers/consumer.mjs";

const file = "src/adapter.js";
const prefix = 'export const sample = "é🚲"; ';
const program = `
  import {defineBretelles} from "bretelles";
  import {eslint} from "bretelles/eslint";
  export default defineBretelles({linters:[
    eslint({"max-params": {guideline:"Use named properties."}}, {denyWarnings:false}),
  ]});
`;

await test("ESLint integration", async (t) => {
  using app = createConsumer(["eslint@10.17.0"]);
  const { cwd, write, cli, types } = app;
  write(
    "eslint.config.mjs",
    `
    export default /** @type {const} */ ([
      {rules:{"max-params":"off","no-debugger":"warn","no-alert":["off"]}},
      {files:["**/adapter.js"], rules:{"max-params":["error",{max:2}]}},
    ]);
  `,
  );

  await t.test(
    "strict preserves the project severity when ESLint directives try to disable warnings",
    () => {
      write(config, program);
      write(file, "// eslint-disable-next-line no-debugger\ndebugger;");
      const data = checkJson(app, { files: [file], status: 1 });
      assert.deepEqual(
        data.issues.map(({ rule }) => rule),
        ["bretelles/no-inline-config"],
      );
      assert.deepEqual(
        data.warnings.map(({ rule }) => rule),
        ["no-debugger"],
      );

      write(file, '/* eslint no-debugger: "off" */\ndebugger;');
      const inline = checkJson(app, { files: [file], status: 1 });
      assert.deepEqual(
        inline.issues.map(({ rule }) => rule),
        ["bretelles/no-inline-config"],
      );
      assert.deepEqual(
        inline.warnings.map(({ rule }) => rule),
        ["no-debugger"],
      );
    },
  );

  await t.test(
    "flat config maps an override, preserves a native warning and types the active keys",
    () => {
      write(file, `export function send(a,b,c){return a+b+c;}\n${prefix}debugger;`);
      write(config, program);
      success(types());
      const data = checkJson(app, { files: [file], status: 1 });
      assert.deepEqual(data.linters, [{ name: "eslint", checked: 1, failed: true }]);
      assert.equal(data.issues.length, 1);
      const [limit] = data.issues;
      assert.equal(limit.guideline, "Use named properties.");
      assert.equal(limit.original.ruleId, "max-params");
      assert.match(limit.message, /3.*2/);
      const [warning] = data.warnings;
      assert.equal(warning.message, warning.original.message);
      assert.deepEqual(warning.at, { file, line: 2, column: prefix.length + 1 });
      write(
        config,
        `${program}
      import type es from "./eslint.config.mjs";
      import type {ESLintRuleName} from "bretelles/eslint";
      const names: ESLintRuleName<typeof es>[] = ["max-params", "no-alert"];
    `,
      );
      const invalid = types();
      assert.notEqual(invalid.status, 0);
      assert.match(invalid.stdout, /Type '"no-alert"'/);
      assert.doesNotMatch(invalid.stdout, /Type '"max-params"'/);
    },
  );

  await t.test(
    "checks enabled rules across every selected file, even when the first is clean",
    () => {
      const other = "src/other.js";
      write(file, "export const first = 1;");
      write(other, "export const other = 1;");
      write(config, program.replace("eslint({", 'eslint({"no-alert":{guideline:"Use a dialog."},'));
      const result = checkJson(app, { files: [other, file] });
      assert.equal(result.linters[0].checked, 2);
      assert.equal(result.configWarnings.length, 1);
      assert.match(result.configWarnings[0].message, /no-alert/);
    },
  );

  await t.test("denies warnings on request and keeps parser errors without a rule", () => {
    write(config, program);
    write(file, "debugger;");
    assert.match(success(cli("check", file)), /1 warning/);
    write(config, program.replace("denyWarnings:false", "denyWarnings:true"));
    assert.equal(checkJson(app, { files: [file], status: 1 }).linters[0].failed, true);
    write(file, "const invalid = ;");
    const result = checkJson(app, { files: [file], status: 1 });
    assert.deepEqual(
      result.issues.map((i) => i.rule),
      ["eslint"],
    );
    assert.equal(result.issues[0].guideline, undefined);
  });

  await t.test("loads a TypeScript flat config for lint and for inactive-rule warnings", () => {
    renameSync(join(cwd, "eslint.config.mjs"), join(cwd, "previous.mjs"));
    write(
      "eslint.config.ts",
      `
      import {defineConfig} from "eslint/config";
      export default defineConfig([{
        rules:{"max-params":["error",{max:2}], "no-debugger":"warn", "no-alert":"off"}
      }]);
    `,
    );
    const typed = `import type es from "./eslint.config.ts";\n${program
      .replace("eslint({", "eslint<typeof es>({")
      .replace("{denyWarnings:", "{nativeTypeScript:true, denyWarnings:")}`;
    write(config, typed);
    success(types());
    write(file, "export function send(a,b,c){return a+b+c;}");
    assert.equal(
      checkJson(app, { files: [file], status: 1 }).issues[0].guideline,
      "Use named properties.",
    );
    write(config, typed.replace("max-params", "no-alert"));
    success(types());
    write(file, "export const valid = 1;");
    const warnings = checkJson(app, { files: [file] }).configWarnings;
    assert.deepEqual(
      warnings.map((w) => w.linter),
      ["eslint"],
    );
    assert.match(warnings[0].message, /no-alert/);
  });
  await t.test("checks calls and lexical bindings with the native parser", () => {
    checkCalls(app, "eslint");
  });

  await t.test("loads the project plugin in native ESLint flat config", () => {
    write(
      "eslint.config.mjs",
      `import shop from "./shop.mjs";
      export default [
        {plugins: {store: shop}},
        {files:["ui/**"], plugins: {store: shop}, rules:{"store/boundary":"error"}},
      ];`,
    );
    checkImports(app, { adapter: "eslint", alias: "store" });
    write(
      "eslint.config.ts",
      `import type { ESLint, Rule } from "eslint";
      import { defineConfig } from "eslint/config";
      import shop from "./shop.mjs";
      const plugin: ESLint.Plugin = shop;
      const boundary: Rule.RuleModule = shop.rules.boundary;
      export default defineConfig([{plugins:{shop},rules:{"shop/boundary":"error"}}]);`,
    );
    success(types());
  });

  await t.test(
    "ESLint reports a missing registration on its declaration when checking the registry",
    () => {
      write(
        "eslint.config.mjs",
        `import shop from "./shop.mjs";
      export default [
        {ignores:["site/pages/ignored.js"]},
        {plugins:{shop},rules:{"shop/routes":"off"}},
        {files:["site/pages/**"],rules:{"shop/routes":"error"}},
      ];`,
      );
      write(
        "site/pages/ignored.js",
        'import {page} from "../api.js"; export const ignored = page();',
      );
      checkProject(app, "eslint");
    },
  );

  await t.test("finds incoming violations from nested configs and respects native ignores", () => {
    checkNested(app, { adapter: "eslint" });
  });
});
