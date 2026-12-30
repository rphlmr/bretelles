import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { installSharedPlugin } from "../helpers/shared-plugin.mjs";
import { registerActivationTests } from "./config-activation.mjs";
import { registerSelectionTests } from "./native-selection.mjs";
import { registerStrictTests } from "./strict-mode.mjs";
import { registerWarningTests } from "./warning-limits.mjs";
import { success } from "../helpers/consumer.mjs";

const consumer = installSharedPlugin();
after(() => consumer[Symbol.dispose]());
consumer.write(
  "api.mjs",
  `
export {readProject} from "bretelles";
export {oxlint} from "bretelles/oxlint";
export {eslint} from "bretelles/eslint";
export {createFixture,runLint,verifyLint} from "bretelles/testing";
`,
);
const { readProject, oxlint, eslint, createFixture, runLint, verifyLint } = await import(
  pathToFileURL(join(consumer.cwd, "api.mjs")).href
);
const installed = {
  root: consumer.cwd,
  dependencies: [
    "bretelles",
    "@acme/eslint-plugin-guard",
    "oxlint",
    "eslint",
    "@types/node",
    "typescript",
  ],
};
const files = {
  "src/views/cart.js": "import {db} from '../server/db.js'; db.transaction(tx=>db.execute(tx));",
  "src/server/db.js": "export const db={};",
  "src/loaders/cart.js": "import '../server/db.js';",
};
const rules = { "@acme/guard/no-raw-db": "error", "@acme/guard/no-db-in-tx": "error" };
const native = {
  categories: { correctness: "off" },
  jsPlugins: ["@acme/eslint-plugin-guard/short"],
  rules,
};
const oxconfig = { ".oxlintrc.json": JSON.stringify(native) };
function fixture(contents) {
  return createFixture({
    ...installed,
    files: {
      ".gitignore": "node_modules/\n",
      "package.json": '{"private":true,"type":"module"}',
      ...contents,
    },
  });
}
function command({ root, entry = join("bretelles", consumer.pkg.bin.bretelles), args }) {
  const result = spawnSync(process.execPath, [join(consumer.cwd, "node_modules", entry), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
  });

  if (result.error) throw result.error;

  return result;
}
function cli(root, args) {
  return command({ root, args: [...args, "--json"] });
}
function findings(result) {
  return result.findings.map((item) => item.rule).toSorted();
}
function checkInstall(scope = []) {
  return runLint(oxlint(), { ...installed, scope, files: { ...files, ...oxconfig } });
}

test("a default factory keeps missing registrations visible in full and targeted checks", () => {
  const project = {
    "api.ts": "export default function definePage() { return {} }",
    "pages/cart.ts": 'import make from "../api.js"; export const cart = make();',
    "routes.ts": "export const pages = [];",
    "lint.mjs": `import {definePlugin, defineRules, referencedOnce} from "bretelles/plugin";
      export default definePlugin({ name: "shop", sources: {}, rules: defineRules({
        register: {
          guideline: "Register every page.",
          rule: referencedOnce({from: "pages/**", createdBy: {file: "api.ts", name: "default"},
            in: {file: "routes.ts", name: "pages"}})
        }
      }) });`,
    ".oxlintrc.json": JSON.stringify({
      categories: { correctness: "off" },
      jsPlugins: ["./lint.mjs"],
      rules: { "shop/register": "error" },
    }),
  };
  const check = (scope) => runLint(oxlint(), { ...installed, files: project, scope });

  for (const scope of [[], ["api.ts"], ["routes.ts"], ["pages/cart.ts"]]) {
    const result = check(scope);
    assert.equal(result.failed, true);
    assert.deepEqual(findings(result), ["shop/register"]);
    assert.equal(result.findings[0].at.file, "pages/cart.ts");
    assert.match(result.findings[0].message, /cart occurs 0 times in pages/);
  }

  project["pages/cart.ts"] = 'import make from "../api.js"; export const cart = (make)();';
  assert.deepEqual(findings(check(["routes.ts"])), ["shop/register"]);
  project["routes.ts"] = 'import * as p from "./pages/cart.js"; export const pages = [p["cart"]];';
  assert.equal(check(["routes.ts"]).failed, false);
});

test("onImport distinguishes type declarations from a local require function", () => {
  const project = {
    "src/db.ts": "export const db = {};",
    "src/view.cts": [
      "type require = string;",
      'export const db = require("./db.js");',
      'export function local(require: (name: string) => unknown) { return require("./db.js"); }',
    ].join("\n"),
    "src/other.cts": 'interface require {} export const db = require("./db.js");',
    "guard.mjs": `
      import {definePlugin, defineRules, onImport} from "bretelles/plugin";
      export default definePlugin({ name:"guard", sources:{include:["src/**"]}, rules:defineRules({
        db:{guideline:"Go through a loader.",rule:onImport(() => "Direct access.")},
      }) });`,
    ".oxlintrc.json": JSON.stringify({
      categories: { correctness: "off" },
      jsPlugins: ["./guard.mjs"],
      rules: { "guard/db": "error" },
    }),
  };

  for (const scope of [[], ["src/db.ts"]]) {
    const result = runLint(oxlint(), { ...installed, files: project, scope });
    assert.deepEqual(result.findings.map(({ at }) => [at.file, at.line]).toSorted(), [
      ["src/other.cts", 1],
      ["src/view.cts", 2],
    ]);
  }
});

test("onImport keeps the resolution mode of each identical specifier in full and targeted checks", () => {
  const caller = "src/views.ts";
  const modern = "src/esm.mts";
  const legacy = "src/legacy.cts";
  const esm = 'import type { DB as Modern } from "#db" with { "resolution-mode": "import" };';
  const cjs = 'import type { DB as Legacy } from "#db" with { "resolution-mode": "require" };';
  const project = {
    "package.json": JSON.stringify({
      type: "module",
      imports: { "#db": { import: `./${modern}`, require: `./${legacy}` } },
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "NodeNext", types: [], noEmit: true },
      include: ["src"],
    }),
    [modern]: 'export type DB = "esm";',
    [legacy]: 'export type DB = "cjs";',
    [caller]: [esm, cjs].join("\r\n"),
    "guard.mjs": `
      import {definePlugin, defineRules, onImport} from "bretelles/plugin";
      export default definePlugin({ name:"guard", sources:{include:["src/**"]}, rules:defineRules({
        legacy:{guideline:"Use ESM.",rule:onImport(site =>
          site.to.endsWith(".cts") ? "Legacy " + site.kind + " at " + site.specifierAt?.column : undefined)},
      }) });`,
    ".oxlintrc.json": JSON.stringify({
      categories: { correctness: "off" },
      jsPlugins: ["./guard.mjs"],
      rules: { "guard/legacy": "error" },
    }),
  };
  const check = (scope) => runLint(oxlint(), { ...installed, files: project, scope });
  const full = check([]);
  assert.deepEqual(findings(full), ["guard/legacy"]);
  const [issue] = full.findings;
  assert.deepEqual(issue.at, { file: caller, line: 2, column: cjs.indexOf('"#db"') + 1 });
  assert.equal(issue.message, `Legacy import at ${issue.at.column}`);
  assert.deepEqual(check([legacy]).findings, full.findings);
  assert.deepEqual(check([modern]).findings, []);
  project[caller] = [cjs, esm].join(" /* 🚲 */ ");
  const reversed = check([caller]);
  assert.deepEqual(
    reversed.findings.map((item) => item.at),
    [{ ...issue.at, line: 1 }],
  );
});

test("a targeted cycle check applies the type policy to each ambiguous owner", () => {
  const caller = "src/a/main.ts";
  const relay = "shared/index.ts";
  const a = "src/a/public.ts";
  const b = "src/b/public.ts";
  const c = "src/c/public.ts";
  const project = {
    [caller]: 'import { run, type Fee } from "../../shared/index.js"; run(); export type F = Fee;',
    [a]: "export const id = 1;",
    [b]: "export const run = () => 1; export type Fee = number;",
    [c]: "export type Rate = number;",
    "src/b/back.ts": 'import { id } from "../a/public.js"; void id;',
    [relay]: 'export type * from "../src/c/public.js"; export * from "../src/b/public.js";',
    "policy.mjs": `import {definePlugin, defineRules, noCycles} from "bretelles/plugin";
      const options = {groupBy:"src/*", followReexports:true};
      export default definePlugin({ name: "org", sources: {}, rules: defineRules({
        values: { guideline: "Break runtime cycles.", rule: noCycles({...options,includeTypes:false}) },
        all: { guideline: "Check type boundaries.", rule: noCycles({...options,includeTypes:true}) },
      }) });`,
    ".oxlintrc.json": JSON.stringify({
      categories: { correctness: "off" },
      jsPlugins: ["./policy.mjs"],
      rules: { "org/values": "error", "org/all": "warn" },
    }),
  };
  const check = (scope) => runLint(oxlint(), { ...installed, files: project, scope });
  const full = check([]);
  assert.deepEqual(findings(full), ["org/all", "org/all", "org/values"]);
  const runtime = check([b]);
  assert.deepEqual(findings(runtime), findings(full));
  assert.match(
    runtime.findings.find((item) => item.rule === "org/values").message,
    /Owner import cycle/,
  );
  const onlyTypes = check([c]);
  assert.equal(onlyTypes.failed, false);
  assert.deepEqual(findings(onlyTypes), ["org/all"]);
  assert.equal(onlyTypes.findings[0].at.file, caller);
  assert.match(onlyTypes.findings[0].message, /Cannot resolve forwarded owner/);
});

test("the installed plugin reports two errors, allows the loader and follows an incoming import", () => {
  assert.deepEqual(findings(checkInstall()), Object.keys(rules).toSorted());
  assert.deepEqual(findings(checkInstall(["src/loaders/cart.js"])), []);
  assert.deepEqual(findings(checkInstall(["src/server/db.js"])), ["@acme/guard/no-raw-db"]);
});

test("a second SDK installation can compose shared import helpers and select their reporters", () => {
  cpSync(
    join(consumer.cwd, "node_modules/bretelles"),
    join(consumer.cwd, "node_modules/@acme/sdk-copy"),
    { recursive: true },
  );
  consumer.write(
    "composition.mjs",
    `
    import assert from "node:assert/strict";
    import { readProject } from "bretelles";
    import { definePlugin, firstMatchingImport } from "@acme/sdk-copy/plugin";
    import { shared } from "@acme/eslint-plugin-guard";
    import { createFixture } from "bretelles/testing";
    using app = createFixture({files: ${JSON.stringify(files)}});
    const project = readProject({root: app.root, scope: ["src/server/db.js"]});
    const imports = shared.filter(entry => entry.name === "no-raw-db");
    const plugin = definePlugin({ name: "test", sources: {}, rules: imports });
    assert.deepEqual(plugin.relatedFiles(project), new Set(["src/views/cart.js", "src/loaders/cart.js"]));
    const group = firstMatchingImport([imports]);
    assert.deepEqual(group.map(r => r.name), ["no-raw-db"]);
  `,
  );
  success(consumer.run(["composition.mjs"]));
});

test("verifyLint must reject a clean expectation when two plugin errors are present", () => {
  const result = checkInstall();
  assert.equal(result.findings.length, 2);
  using app = fixture(oxconfig);
  assert.throws(() => verifyLint({ root: app.root, files, errors: [] }), /Expected exit 0/);
  verifyLint({
    root: app.root,
    files,
    errors: result.findings.map((f) => ({ file: f.at.file, code: f.original.code })),
  });
});

test("workspace fixtures use local and hoisted packages, including import-only plugins", () => {
  const local = "packages/cart";
  using app = fixture({
    [`${local}/package.json`]: '{"type":"module","private":true}',
    [`${local}/node_modules/@team/preset/package.json`]:
      '{"type":"module","exports":{"import":"./index.js"}}',
    [`${local}/node_modules/@team/preset/index.js`]:
      'export default {"@acme/guard/no-raw-db":"error"};',
    "node_modules/@team/preset/package.json": '{"type":"module","exports":"./index.js"}',
    "node_modules/@team/preset/index.js": "export default {};",
    [`${local}/.oxlintrc.json`]: oxconfig[".oxlintrc.json"],
  });
  const root = join(app.root, local);
  const result = runLint(oxlint(), {
    root,
    dependencies: ["@team/preset", "@acme/eslint-plugin-guard", "oxlint"],
    files: {
      ...files,
      "oxlint.config.ts": `import rules from "@team/preset";
        export default {categories:{correctness:"off"},jsPlugins:["@acme/eslint-plugin-guard/short"],rules};`,
    },
  });
  assert.deepEqual(findings(result), ["@acme/guard/no-raw-db"]);
  verifyLint({
    root,
    files,
    errors: [
      { file: "src/views/cart.js", code: "@acme/guard(no-raw-db)" },
      { file: "src/views/cart.js", code: "@acme/guard(no-db-in-tx)" },
    ],
  });
  assert.throws(
    () => createFixture({ root, files: {}, dependencies: ["@team/absent"] }),
    /@team\/absent/,
  );
});

test("verifyLint can reassign overlapping help matches without consuming a diagnostic twice", () => {
  const paths = [
    { name: "foo", message: "Read foo and bar" },
    { name: "bar", message: "Read foo" },
  ];
  using app = fixture({
    ".oxlintrc.json": JSON.stringify({ rules: { "no-restricted-imports": ["error", { paths }] } }),
  });
  const error = { file: "app.ts", code: "eslint(no-restricted-imports)" };
  const specific = { ...error, help: "bar" };

  for (const code of ['import "foo"; import "bar";', 'import "bar"; import "foo";']) {
    const options = { root: app.root, files: { "app.ts": code } };
    verifyLint({ ...options, errors: [{ ...error, help: "Read foo" }, specific] });
    verifyLint({ ...options, errors: [error, specific] });
    assert.throws(() => verifyLint({ ...options, errors: [specific, specific] }), /Expected.*bar/);
  }
});

test("verifyLint preserves root-only excludeFiles when replaying a TypeScript override", () => {
  const settings = {
    rules: { "no-debugger": "error" },
    overrides: [
      { files: ["**/*.ts"], excludeFiles: ["./cart.ts"], rules: { "no-debugger": "off" } },
    ],
  };
  using app = fixture({ "oxlint.config.ts": `export default ${JSON.stringify(settings)};` });
  verifyLint({
    root: app.root,
    files: { "cart.ts": "debugger;", "src/cart.ts": "debugger;" },
    errors: [{ file: "cart.ts", code: "eslint(no-debugger)" }],
  });
});

test("Oxlint overrides agree in rules, native checks and verifyLint for printed and raw globs", () => {
  const sample = {
    "cart.js": "debugger;",
    "src/cart.js": "debugger;",
    "src/.hidden.js": "debugger;",
  };
  const input = {
    categories: { correctness: "off" },
    overrides: [
      { files: ["*.js"], rules: { "no-debugger": "warn" } },
      { files: ["./*.js", "src/*.JS"], rules: { "no-debugger": "error" } },
    ],
  };
  const errors = [{ file: "cart.js", code: "eslint(no-debugger)" }];

  for (const config of [
    { "oxlint.config.ts": `export default ${JSON.stringify(input)};` },
    { ".oxlintrc.json": JSON.stringify(input) },
  ]) {
    using app = fixture({
      ...sample,
      ...config,
      "bretelles.config.ts":
        'import {oxlint} from "bretelles/oxlint"; export default {linters:[oxlint({"no-debugger":{guideline:"Remove breakpoints."}})]};',
    });
    const data = cli(app.root, ["check", ...Object.keys(sample)]);
    assert.equal(data.status, 1, data.stderr + data.stdout);
    const { issues, warnings } = JSON.parse(data.stdout);
    assert.deepEqual(
      issues.map(({ at }) => at.file),
      ["cart.js"],
    );
    assert.deepEqual(warnings.map(({ at }) => at.file).toSorted(), [
      "src/.hidden.js",
      "src/cart.js",
    ]);

    for (const file of Object.keys(sample)) {
      const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
      const rule = lookup.rules.find(({ name }) => name === "oxlint/no-debugger");
      assert.equal(rule?.severity, file === "cart.js" ? "error" : "warning", file);
    }

    verifyLint({ root: app.root, files: sample, errors });
  }
});

test("verifyLint resolves checkout plugins while overrides, Git and ignores use the fixture", () => {
  const config = {
    categories: { correctness: "off" },
    overrides: [
      {
        files: ["src/views/**"],
        jsPlugins: [{ name: "policy", specifier: "./local.ts" }],
        rules: { "policy/no-raw-db": "error" },
      },
    ],
    ignorePatterns: ["ignored/**"],
  };
  const local = `
    import {definePlugin} from "bretelles/plugin";
    import {shared} from "@acme/eslint-plugin-guard";
    export default definePlugin({ name: "guard", rules:shared, sources:{from:"git"} });
  `;

  for (const contents of [
    { "oxlint.config.ts": `export default ${JSON.stringify(config)};` },
    {
      ".oxlintrc.jsonc":
        '{ // shared base\n"extends": ["./base.json"], "ignorePatterns":["ignored/**"], }',
      "base.json": JSON.stringify(config),
    },
  ]) {
    using app = fixture({ ...contents, "local.ts": local, "src/views/cart.js": "const = ;" });
    const options = {
      root: app.root,
      files,
      errors: [{ file: "src/views/cart.js", code: "policy(no-raw-db)" }],
    };
    verifyLint(options);
    assert.throws(
      () => verifyLint({ ...options, files: { ...files, "ignored/case.js": "" } }),
      /skipped/,
    );
  }
});

const typedConfig = JSON.stringify({
  compilerOptions: {
    module: "NodeNext",
    target: "ES2024",
    strict: true,
    exactOptionalPropertyTypes: true,
    types: ["node"],
    noEmit: true,
  },
  include: ["oxlint.config.ts", "src/*.ts"],
});

function typecheck(root) {
  success(command({ root, entry: "typescript/bin/tsc", args: ["-p", "tsconfig.json"] }));
}

for (const name of ["react", "react-hooks"]) {
  test(`Oxlint hook reviews keep the configured ${name} ID in file lookup and diagnostics`, () => {
    const id = `${name}/rules-of-hooks`;
    const file = "src/App.tsx";
    const guideline = "Call hooks unconditionally.";
    using app = fixture({
      "tsconfig.json": typedConfig,
      [file]:
        'import React from "react"; export function App(){ if (flag) { React.useEffect(() => {}, []); } return null; }',
      "oxlint.config.ts": `
        import {defineConfig} from "oxlint";
        import {defineBretelles} from "bretelles";
        import {configureRules,oxlint} from "bretelles/oxlint";
        const configured=configureRules({"${id}":{rule:"warn",guideline:"${guideline}"}});
        if (false) {
          // @ts-expect-error Neither spelling accepts an options object.
          configureRules({"${id}":{rule:["warn",{max:2}],guideline:"Check hook usage."}});
          // @ts-expect-error Review IDs keep the spelling in this configuration.
          oxlint(configured,{reviewWarnings:["${name === "react" ? "react-hooks" : "react"}/rules-of-hooks"]});
        }
        export default defineConfig({categories:{correctness:"off"},plugins:["react"],rules:configured.rules});
        export const bretelles=defineBretelles({linters:[oxlint(configured,{denyWarnings:true,reviewWarnings:["${id}"]})]});
      `,
    });
    typecheck(app.root);
    const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
    const rule = lookup.rules.find((entry) => entry.name === `oxlint/${id}`);
    assert.equal(rule.review, true);
    assert.match(
      success(command({ root: app.root, args: ["rules", "--file", file] })),
      /\[warning · review\]/,
    );
    assert.deepEqual(
      [rule.status, rule.severity, rule.guideline],
      ["enabled", "warning", guideline],
    );
    const check = JSON.parse(success(cli(app.root, ["check", file])));
    assert.deepEqual(check.warnings, []);
    assert.deepEqual(
      check.reviews.map((item) => [item.rule, item.guideline, item.original.code]),
      [[id, guideline, "react-hooks(rules-of-hooks)"]],
    );
  });
}

test("TypeScript aliases preserve native option types, completions and the declared review IDs", () => {
  const file = "src/demo.ts";
  using app = fixture({
    "tsconfig.json": typedConfig,
    [file]: "const ignored: any = 0;",
    "oxlint.config.ts": `
      import {defineConfig} from "oxlint";
      import {configureRules,oxlint,type OxlintRuleName} from "bretelles/oxlint";
      const configured = configureRules({
        "@typescript-eslint/no-explicit-any": {rule:"warn",guideline:"Use unknown."},
        "typescript/no-unused-vars": {rule:["warn",{args:"none"}],guideline:"Keep used bindings."},
        "react-hooks/rules-of-hooks": "off",
      });
      const config = defineConfig({categories:{correctness:"off"},plugins:["typescript","react"],rules:configured.rules} as const);
      type Name = OxlintRuleName<typeof config>;
      const id:Name = "@typescript-eslint/no-explicit-any";
      // @ts-expect-error Disabled aliases must exclude the canonical ID too.
      const disabled:Name = "react/rules-of-hooks";
      if (false) {
        // @ts-expect-error The TypeScript alias shares the core options.
        configureRules({"@typescript-eslint/no-unused-vars":["warn",{max:2}]});
      }
      export default config;
      export const bretelles={linters:[oxlint(configured,{denyWarnings:true,reviewWarnings:[id,"typescript/no-unused-vars"]})]};
    `,
  });
  typecheck(app.root);
  const data = JSON.parse(success(cli(app.root, ["check", file])));
  assert.deepEqual(data.reviews.map((item) => item.rule).toSorted(), [
    "@typescript-eslint/no-explicit-any",
    "typescript/no-unused-vars",
  ]);
  assert.equal(data.configWarnings, undefined);
});

test("noCallsInCallback follows a local overloaded callback to its implementation", () => {
  const file = "src/effect.ts";
  using app = fixture({
    "tsconfig.json": typedConfig,
    "bretelles.config.ts":
      'import {oxlint} from "bretelles/oxlint"; export default {linters:[oxlint()]};',
    ".oxlintrc.json": JSON.stringify({ ...native, rules: { "@acme/guard/no-retry": "error" } }),
    "src/react.d.ts":
      'declare module "react" { export function useEffect(handler: () => void, deps: unknown[]): void; }',
  });

  for (const overload of ["", "function trigger(): void;"]) {
    writeFileSync(
      join(app.root, file),
      `import { useEffect } from "react";
      declare const api: { retry():void };
      ${overload}
      function trigger(): void { api.retry(); }
      useEffect(trigger, []);`,
    );
    typecheck(app.root);
    const result = cli(app.root, ["check", file]);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.deepEqual(
      JSON.parse(result.stdout).issues.map((item) => item.rule),
      ["@acme/guard/no-retry"],
    );
  }
});

function reviewConfig(short) {
  const moduleName = `@acme/eslint-plugin-guard${short ? "/short" : ""}`;
  const rule = "@acme/guard/no-retry";

  return {
    "tsconfig.json": typedConfig,
    "src/views/action.js": 'import {useEffect} from "react"; useEffect(()=>op.retry(), []);',
    "oxlint.config.ts": `
      import {defineConfig} from "oxlint";
      import {defineBretelles} from "bretelles";
      import {configureRules,oxlint} from "bretelles/oxlint";
      import guard from "${moduleName}";
      const configured=configureRules({}, {plugins:[guard], defaultSeverity:"error",review:["${rule}"]});
      export default defineConfig({categories:{correctness:"off"},jsPlugins:["${moduleName}"],rules:configured.rules});
      export const bretelles=defineBretelles({linters:[oxlint(configured,{denyWarnings:true})]});
    `,
  };
}

for (const short of [true, false]) {
  test(
    short
      ? "the short namespace yields one non-blocking review"
      : "A typed review with a package-style namespace must resolve at runtime",
    () => {
      using app = fixture(reviewConfig(short));
      typecheck(app.root);
      const catalog = cli(app.root, ["rules"]);
      assert.equal(catalog.status, 0, catalog.stderr + catalog.stdout);
      const check = cli(app.root, ["check", "src"]);
      assert.equal(check.status, 0, check.stderr + check.stdout);
      assert.deepEqual(
        JSON.parse(check.stdout).reviews.map((r) => r.rule),
        ["@acme/guard/no-retry"],
      );
    },
  );
}

test("package IDs and typos fail at typecheck and runtime, with the native name in the correction", () => {
  const config = reviewConfig(false);
  const source = config["oxlint.config.ts"];
  const id = "@acme/eslint-plugin-guard/no-retry";
  using app = fixture({
    ...config,
    "oxlint.config.ts": source.replace("@acme/guard/no-retry", id),
  });
  const types = command({
    root: app.root,
    entry: "typescript/bin/tsc",
    args: ["-p", "tsconfig.json"],
  });
  assert.notEqual(types.status, 0);
  assert.match(types.stdout, /eslint-plugin-guard\/no-retry/);
  const catalog = cli(app.root, ["rules"]);
  assert.equal(catalog.status, 2);
  assert.match(catalog.stderr, /Use @acme\/guard\/no-retry/);
});

test("an explicit alias works for settings, typed reviews, discovery and the native diagnostic", () => {
  const config = reviewConfig(false);
  const source = config["oxlint.config.ts"]
    .replace("plugins:[guard]", 'plugins:[{name:"policy",plugin:guard}]')
    .replace("@acme/guard/no-retry", "policy/no-retry")
    .replace(
      'jsPlugins:["@acme/eslint-plugin-guard"]',
      'jsPlugins:[{name:"policy",specifier:"@acme/eslint-plugin-guard"}]',
    );
  using app = fixture({
    ...config,
    "oxlint.config.ts": `${source}
    const options = { plugins: [{name:"policy",plugin:guard}], defaultSeverity:"error" } as const;
    const dynamic = [] as ("policy/no-retry"|"policy/no-raw-db")[];
    const selection = configureRules({"policy/signature":"off"}, {...options, review:dynamic});
    const disabled: "off" = selection.rules["policy/signature"];
    // @ts-expect-error A dynamic review selection may leave the default in place.
    const warning: "warn" = selection.rules["policy/no-retry"];
    if (false) {
      // @ts-expect-error The registration has an alias.
      configureRules({"@acme/guard/no-retry":"error"}, options);
      // @ts-expect-error Misspelled plugin key.
      configureRules({"policy/no-rettry":"error"}, options);
      // @ts-expect-error A review default already sets the rule's severity.
      configureRules({"policy/no-retry":"error"}, {...options, review:["policy/no-retry"]});
      // @ts-expect-error Review IDs in the adapter must use the same namespace.
      oxlint(configured,{reviewWarnings:["@acme/guard/no-retry"]});
    }
  `,
  });
  success(command({ root: app.root, entry: "typescript/bin/tsc", args: ["-p", "tsconfig.json"] }));
  const catalog = JSON.parse(success(cli(app.root, ["rules"])));
  assert.ok(catalog.rules.some((r) => r.name === "oxlint/policy/no-retry"));
  const result = JSON.parse(success(cli(app.root, ["check", "src"])));
  assert.deepEqual(
    result.reviews.map((r) => r.rule),
    ["policy/no-retry"],
  );
});

test("a versioned preset activates only its selected rules and needs no index for syntax checks", () => {
  const source = `
    import {defineConfig} from "oxlint";
    import {defineBretelles} from "bretelles";
    import {configureRules,oxlint} from "bretelles/oxlint";
    import guard, {recommended} from "@acme/eslint-plugin-guard";
    const options = {plugins:[guard]} as const;
    const configured = configureRules({...recommended(), "@acme/guard/no-raw-db":"off"},options);
    if (false) {
      const level: "warn" = configured.rules["@acme/guard/no-retry"];
      const alias: "error" = recommended("policy")["policy/no-db-in-tx"];
      // @ts-expect-error An explicit alias replaces the default namespace.
      recommended("policy")["@acme/guard/no-retry"];
      // @ts-expect-error The runtime alias must agree with the type.
      recommended<"policy">();
      oxlint(configured, {reviewWarnings:["@acme/guard/no-raw-db"]});
      // @ts-expect-error The package publishes more rules than the consumer enabled.
      oxlint(configured, {reviewWarnings:["@acme/guard/signature"]});
      // @ts-expect-error A misspelled rule in this namespace is invalid.
      configureRules({...recommended(), "@acme/guard/no-retryy":"warn"},options);
      // @ts-expect-error A review default would implicitly enable additional rules.
      configureRules(recommended(),{...options,review:["@acme/guard/signature"]});
    }
    export default defineConfig({categories:{correctness:"off"},jsPlugins:["@acme/eslint-plugin-guard"],rules:configured.rules});
    export const bretelles=defineBretelles({linters:[oxlint(configured)]});
  `;
  using app = fixture({
    ...files,
    "src/broken.ts": "const = ;",
    "tsconfig.json": JSON.stringify({ ...JSON.parse(typedConfig), include: ["oxlint.config.mts"] }),
    "oxlint.config.mts": source,
    "oxlint.config.js": 'throw Error("Oxlint does not automatically load this file")',
  });
  typecheck(app.root);
  const check = cli(app.root, ["check", "src/views/cart.js"]);
  assert.equal(check.status, 1, check.stderr + check.stdout);
  const data = JSON.parse(check.stdout);
  assert.deepEqual(
    data.issues.map((i) => i.rule),
    ["@acme/guard/no-db-in-tx"],
  );
  assert.equal(data.configWarnings, undefined);
  assert.equal(data.index, null);
});

test("the consumer chooses the shared index and a host can lint unsaved changes without writing to disk", () => {
  const result = runLint(oxlint(), {
    ...installed,
    scope: ["src/server/db.js"],
    sources: { include: ["src/**/*.js"] },
    files: { ...files, ...oxconfig, "fixtures/broken.ts": "const = ;" },
  });
  assert.deepEqual(findings(result), ["@acme/guard/no-raw-db"]);
  using app = fixture({
    ...files,
    "editor.ts": consumer.example("PROJECT.md", "function lintBuffer("),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        module: "NodeNext",
        target: "ES2024",
        types: ["node"],
        noEmit: true,
      },
      files: ["editor.ts"],
    }),
    "run.mjs": `
    import assert from "node:assert/strict";
    import {readFileSync} from "node:fs";
    import {lintBuffer} from "./editor.ts";
    const file="src/views/cart.js";
    const disk=readFileSync(file,"utf8");
    const counts=[];
    for (const text of ["export {};", disk, "export {};"]) {
      const [result]=await lintBuffer(file,text);
      counts.push(result.errorCount);
    }
    assert.deepEqual(counts,[0,1,0]);
    assert.equal(readFileSync(file,"utf8"),disk);
  `,
  });
  success(command({ root: app.root, entry: "typescript/bin/tsc", args: ["-p", "tsconfig.json"] }));
  success(
    spawnSync(process.execPath, ["run.mjs"], { cwd: app.root, encoding: "utf8", timeout: 60_000 }),
  );
});

test("all SDK entries typecheck in an ES2022 app with no ambient Node types", () => {
  const entrypoints = Object.keys(consumer.pkg.exports).map((key) => `bretelles${key.slice(1)}`);
  consumer.write(
    "portable.ts",
    `${entrypoints.map((name, i) => `export type Entry${i} = typeof import("${name}");`).join("\n")}
    import { getImports, onProject, perProject } from "bretelles/plugin";
    import type { Project } from "bretelles";
    const all = perProject(project => getImports(project, { specifier: "react" }));
    onProject(({ project }) => all(project).map(at => ({ at, message: "React import." })));
    const full = perProject((project: Project) => project.imports());
    onProject(({ project }) => {
      // @ts-expect-error A plugin snapshot cannot provide the full project API.
      full(project);
      return [];
    });`,
  );
  consumer.write(
    "portable.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        skipLibCheck: false,
        module: "ESNext",
        moduleResolution: "bundler",
        target: "ES2022",
        lib: ["ES2022", "DOM"],
        types: [],
        noEmit: true,
      },
      files: ["portable.ts"],
    }),
  );
  success(consumer.run(["node_modules/typescript/bin/tsc", "-p", "portable.json"]));
});

test("a published preset uses the consuming team's ESLint alias and local guidelines", () => {
  using app = fixture({
    ...files,
    "bretelles.config.ts":
      'import {eslint} from "bretelles/eslint"; export default {linters:[eslint()]};',
    "eslint.config.mjs": `import guard, {recommended} from "@acme/eslint-plugin-guard";
      export default [{plugins:{policy:guard}, rules:recommended("policy")}];`,
  });
  const result = cli(app.root, ["check", "src"]);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.deepEqual(
    JSON.parse(result.stdout).issues.map(({ rule, guideline }) => [rule, guideline]),
    [["policy/no-db-in-tx", "Use the transaction handle."]],
  );
});

function eslintCopy(spread) {
  using app = fixture({
    ...files,
    "bretelles.config.ts":
      'import {defineBretelles} from "bretelles"; import {eslint} from "bretelles/eslint"; export default defineBretelles({linters:[eslint()]});',
    "eslint.config.mjs": `import guard from "@acme/eslint-plugin-guard"; export default [{plugins:{policy:${spread ? "{...guard,configs:{}}" : "guard"}},rules:{"policy/no-raw-db":"error"}}];`,
  });
  const full = cli(app.root, ["check", "src"]);
  assert.equal(full.status, 1, full.stderr + full.stdout);
  assert.deepEqual(
    JSON.parse(full.stdout).issues.map((i) => i.rule),
    ["policy/no-raw-db"],
  );
  const focused = cli(app.root, ["check", "src/server/db.js"]);

  return {
    status: focused.status,
    issues: JSON.parse(focused.stdout).issues.map((i) => [i.rule, i.at.file]),
  };
}
test("A copied ESLint plugin must not lose incoming findings in a target-only run", () => {
  const direct = eslintCopy(false);
  assert.deepEqual(direct, { status: 1, issues: [["policy/no-raw-db", "src/views/cart.js"]] });
  assert.deepEqual(eslintCopy(true), direct);
});

test("a standalone .mts config works in a CommonJS package and rejects duplicate entry points", () => {
  const config =
    'import {eslint} from "bretelles/eslint"; export default {linters:[eslint({"no-debugger":{guideline:"Remove breakpoints."}})]};';
  using app = fixture({
    "package.json": '{"type":"commonjs","private":true}',
    "bretelles.config.mts": config,
    "oxlint.config.mts": 'throw new Error("Unrelated config executed.");',
    "eslint.config.mjs": 'export default [{rules:{"no-debugger":"error"}}];',
    "app.cjs": "debugger;",
  });
  const result = cli(app.root, ["check", "app.cjs"]);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.equal(JSON.parse(result.stdout).issues[0]?.guideline, "Remove breakpoints.");
  writeFileSync(join(app.root, "bretelles.config.ts"), config);
  const duplicate = cli(app.root, ["rules"]);
  assert.equal(duplicate.status, 2);
  assert.match(duplicate.stderr, /bretelles\.config\.ts.*bretelles\.config\.mts/);
});

test("invalid module resolution cannot turn an incoming import violation into a clean check", () => {
  const target = "src/server/db.ts";
  using app = fixture({
    ...oxconfig,
    "bretelles.config.ts":
      'import {oxlint} from "bretelles/oxlint"; export default {linters:[oxlint()]};',
    "lint.ts": "export {};",
    [target]: "export const db={};",
    "src/views/cart.ts": "import {db} from '@/server/db'; db.query();",
  });
  function configure(compilerOptions) {
    writeFileSync(
      join(app.root, "tsconfig.json"),
      JSON.stringify({ include: ["src/views"], compilerOptions }),
    );
  }
  const common = { moduleResolution: "Bundler", rootDir: "./src", paths: { "@/*": ["./src/*"] } };
  configure({ ...common, baseUrl: "./src", paths: { "@/*": ["*"] } });

  for (const scope of [[], [target]]) {
    const invalid = cli(app.root, ["check", ...scope]);
    assert.equal(invalid.status, 2, invalid.stderr + invalid.stdout);
    assert.match(invalid.stderr, /tsconfig\.json.*TS50(?:90|89)|tsconfig\.json.*TS5102/);
  }

  configure({ ...common, module: "ESNext", moduleResolution: "NodeNext" });
  assert.throws(() => readProject({ root: app.root }), /tsconfig\.json.*TS5110/);
  configure(common);
  const valid = cli(app.root, ["check", target]);
  assert.equal(valid.status, 1, valid.stderr + valid.stdout);
  assert.equal(JSON.parse(valid.stdout).issues[0]?.rule, "@acme/guard/no-raw-db");

  configure({ moduleResolution: "node" });
  writeFileSync(
    join(app.root, "tsconfig.bretelles.json"),
    JSON.stringify({ compilerOptions: common }),
  );
  writeFileSync(
    join(app.root, "bretelles.config.ts"),
    'import {oxlint} from "bretelles/oxlint"; export default {sources:{tsconfig:"tsconfig.bretelles.json"},linters:[oxlint()]};',
  );
  const dedicated = cli(app.root, ["check", target]);
  assert.equal(dedicated.status, 1, dedicated.stderr + dedicated.stdout);
  assert.deepEqual(JSON.parse(dedicated.stdout).issues, JSON.parse(valid.stdout).issues);
});

test("An alias in a referenced app config must enforce the same import boundary", () => {
  const appConfig = JSON.stringify({
    compilerOptions: {
      module: "ESNext",
      moduleResolution: "bundler",
      paths: { "@/*": ["./src/*"] },
    },
    include: ["src"],
  });
  const base = {
    ...oxconfig,
    "src/views/cart.ts": "import {db} from '@/server/db'; db.query();",
    "src/server/db.ts": "export const db={query(){}};",
    "tsconfig.app.json": appConfig,
  };
  function analyze(rootConfig) {
    const contents = { ...base, "tsconfig.json": JSON.stringify(rootConfig) };
    using app = fixture(contents);
    const edge = readProject({ root: app.root }).imports({ from: "src/views/cart.ts" })[0];
    const result = runLint(oxlint(), { ...installed, files: contents });

    return { target: edge.target, resolution: edge.resolution, rules: findings(result) };
  }
  const extended = analyze({ extends: "./tsconfig.app.json" });
  assert.deepEqual(extended, {
    target: "src/server/db.ts",
    resolution: "source",
    rules: ["@acme/guard/no-raw-db"],
  });
  assert.deepEqual(analyze({ files: [], references: [{ path: "./tsconfig.app.json" }] }), extended);
});

function workspace({ specifier, scope = [], onlyUndeclared = false }) {
  const settings = onlyUndeclared
    ? { "corp/undeclared": "error" }
    : { "corp/public-only": "error", "corp/boundary": "error" };
  const contents = {
    ".oxlintrc.json": JSON.stringify({
      categories: { correctness: "off" },
      jsPlugins: ["./lint.mjs"],
      rules: settings,
    }),
    "lint.mjs": `
      import {definePlugin,defineRules,publicEntries,noImports} from "bretelles/plugin";
      export default definePlugin({name:"corp",sources:{},rules:defineRules({
        undeclared:{guideline:"Only import declared workspace paths.",rule:noImports(({edge})=>edge.resolution==="undeclared")},
        "public-only":{guideline:"Use the contract.",rule:publicEntries({groupBy:"packages/*",entries:"**/index.ts"})},
        boundary:{guideline:"No private DB.",rule:noImports({from:"packages/cart/**",to:"packages/db/private.ts"})},
      })});
    `,
    "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
    "packages/cart/package.json": JSON.stringify({ name: "@acme/cart", type: "module" }),
    "packages/db/package.json": JSON.stringify({
      name: "@acme/db",
      type: "module",
      exports: { ".": "./index.ts" },
    }),
    "packages/db/index.ts": "export const api={};",
    "packages/db/private.ts": "export const db={};",
    "packages/cart/index.ts": `import {db} from "${specifier}"; console.log(db);`,
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "ESNext",
        moduleResolution: "bundler",
        paths: { "@acme/db/*": ["./packages/db/*"], "@db/*": ["./packages/db/*"] },
      },
    }),
  };
  using app = fixture(contents);
  const edge = readProject({ root: app.root }).imports({ from: "packages/cart/index.ts" })[0];
  assert.equal(edge.target, "packages/db/private.ts");

  return findings(runLint(oxlint(), { ...installed, scope, files: contents }));
}
test("An indexed private workspace file must keep its boundary through a package-style alias", () => {
  const expected = ["corp/boundary", "corp/public-only"];

  for (const specifier of ["../db/private", "@db/private", "@acme/db/private"]) {
    assert.deepEqual(workspace({ specifier }), expected, specifier);
  }
});
test("A target-only run must retain the undeclared import found by the full check", () => {
  const options = { specifier: "@acme/db/private", onlyUndeclared: true };
  const full = workspace(options);
  assert.deepEqual(full, ["corp/undeclared"]);
  assert.deepEqual(workspace({ ...options, scope: ["packages/db/private.ts"] }), full);
});

registerSelectionTests({ fixture, cli, files, installed, oxlint, runLint });
registerWarningTests({ fixture, cli, command, installed, oxlint, runLint });
registerActivationTests({ fixture, cli, command });
registerStrictTests({ fixture, cli, installed, eslint, runLint });

test("the installed adapter contract narrows every preparation mode and keeps inspection in the trusted checkout", () => {
  using app = fixture({
    "src/app.ts": "export const app = 1;",
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        target: "ES2024",
        strict: true,
        exactOptionalPropertyTypes: true,
        types: ["node"],
        noEmit: true,
      },
      files: ["host.ts"],
    }),
    "host.ts": `
      import assert from "node:assert/strict";
      import {runChecker, type Linter, type PrepareInput} from "bretelles";
      import {eslint} from "bretelles/eslint";
      const file="src/app.ts";
      const calls:unknown[]=[];
      const adapter:Linter={
        name:"custom",
        prepare(input:PrepareInput){
          assert.equal(input.root,process.cwd());
          switch(input.mode){
            case "rules": calls.push([input.mode,input.file]);break;
            case "inspect": calls.push([input.mode,input.scope]);break;
            default: calls.push([input.mode,input.scope]);
          }
          return adapter;
        },
        run({scope}){return {checked:1,checkedFiles:[...scope],failed:false,findings:[]};}
      };
      for(const args of [["rules"],["rules","--file",file],["explain","--root","src"],["--trace-imports",file],["check",file],["discover"]]){
        const code=await runChecker({load:()=>({linters:[adapter]}),args});
        assert.equal(code,0);
      }
      assert.deepEqual(calls,[
        ["rules",undefined],["rules",file],["inspect",undefined],["inspect",[file]],["check",[file]],["discover",[]],
      ]);
      const extra={root:".",mode:"rules",scope:[]} as const;
      const check:Extract<PrepareInput,{mode:"check"}>={root:".",mode:"check",scope:[file]};
      assert.deepEqual(check.scope,[file]);
      const native=eslint({},{reviewWarnings:["disabled/rule"]});
      // @ts-expect-error Rules mode only accepts a single file. Runtime behavior still follows the mode.
      assert.deepEqual(native.prepare?.(extra)?.guidance,[]);
      // @ts-expect-error A check must specify its scope.
      const missing:PrepareInput={root:".",mode:"check"};
    `,
  });
  success(command({ root: app.root, entry: "typescript/bin/tsc", args: ["-p", "tsconfig.json"] }));
  success(
    spawnSync(process.execPath, ["host.ts"], { cwd: app.root, encoding: "utf8", timeout: 60_000 }),
  );
});
