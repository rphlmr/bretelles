import { checkCalls, checkImports, checkNested, checkProject } from "../helpers/plugin.mjs";
import assert from "node:assert/strict";
import { readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { test } from "node:test";
import { checkJson, config, createConsumer, success } from "../helpers/consumer.mjs";

await test("Oxlint integration", async (t) => {
  using app = createConsumer(["oxlint@1.98.0", "@oxlint/plugins@1.98.0"]);
  const { cwd, write, cli, types } = app;
  await t.test("the component configuration and rule examples typecheck with Oxlint", () => {
    const samples = [
      ["README.md", "bretelles/formats"],
      ["LINTERS.md", "settings: bretelles.settings"],
      ["PROJECT.md", "bretelles/formats"],
      ["PLUGINS.md", "edge.region?.role"],
    ];

    for (const [guide, fragment] of samples)
      write(`sample-${guide}.ts`, app.example(guide, fragment));

    success(types());

    for (const [guide] of samples) unlinkSync(join(cwd, `sample-${guide}.ts`));
  });
  const native = {
    categories: { correctness: "off" },
    rules: { "no-console": "error", "no-debugger": "warn", "no-alert": "off" },
    overrides: [
      {
        files: ["**/demo.ts"],
        rules: { "max-params": ["error", { max: 2 }] },
      },
    ],
  };
  write(".oxlintrc.json", JSON.stringify(native));
  const file = "src/demo.ts";
  const prefix = 'export const sample = "é🚲"; ';
  write(
    file,
    [
      "export function send(a:number,b:number,c:number){ console.log(a,b,c); }",
      `${prefix}debugger;`,
    ].join("\n"),
  );
  const program = `
    import { defineBretelles } from "bretelles";
    import { oxlint } from "bretelles/oxlint";
    export default defineBretelles({
      strict: true,
      linters:[oxlint({
        "max-params": {guideline:"Use named properties."},
        "no-debugger": {guideline:"Remove breakpoints before delivery."},
      },{denyWarnings:false})],
    });
  `;
  await t.test(
    "a guided warning can request review while the native linter controls severity",
    () => {
      const sample = "review.ts";
      write(sample, "debugger;");
      write(
        config,
        `
      import { defineBretelles } from "bretelles";
      import { oxlint } from "bretelles/oxlint";
      export default defineBretelles({
        linters: [oxlint({ "no-debugger": { guideline: "Check that this probe is intentional." } },
          { denyWarnings:true, reviewWarnings: ["no-debugger"] })],
      });
    `,
      );

      const data = checkJson(app, { files: [sample] });
      assert.deepEqual(data.warnings, []);
      assert.deepEqual(data.issues, []);
      assert.deepEqual(
        data.reviews.map(({ rule, severity }) => [rule, severity]),
        [["no-debugger", "warning"]],
      );
      assert.match(success(cli("check", "--details", sample)), /\[review\] oxlint\/no-debugger/);

      const output = success(cli("discover", sample));
      assert.match(output, /oxlint\/no-debugger \[warning · review\]/);
      assert.doesNotMatch(output, /Active rules: \(none\)/);
      assert.deepEqual(
        JSON.parse(success(cli("discover", "--json", sample))).rules.map((rule) => [
          rule.name,
          rule.status,
          rule.severity,
          rule.review,
        ]),
        [
          ["oxlint/no-debugger", "enabled", "warning", true],
          ["bretelles/no-inline-config", "enabled", "error", undefined],
        ],
      );

      write(".oxlintrc.json", JSON.stringify({ ...native, rules: { "no-debugger": "error" } }));
      const failed = checkJson(app, { files: [sample], status: 1 });
      assert.deepEqual(failed.reviews, []);
      assert.equal(failed.issues[0]?.rule, "no-debugger");
      write(".oxlintrc.json", JSON.stringify(native));
      write(sample, "export {};");
    },
  );

  await t.test("lists mapped rules without inspecting a native configuration", () => {
    write(config, program);
    assert.deepEqual(JSON.parse(success(cli("rules", "--json"))).rules, [
      { name: "oxlint/max-params", linter: "oxlint", guideline: "Use named properties." },
      {
        name: "oxlint/no-debugger",
        linter: "oxlint",
        guideline: "Remove breakpoints before delivery.",
      },
      {
        name: "bretelles/no-inline-config",
        guideline:
          "Remove the inline lint directive. Scope the setting to this path with `files` in ESLint or `overrides` in Oxlint.",
      },
    ]);
    assert.match(success(cli("rules", "oxlint/max-params")), /Use named properties/);
    assert.equal(cli("rules", "--architecture").status, 2);
  });
  await t.test(
    "strict uses the native scope and can be disabled without changing the linter",
    () => {
      const target = "src/strict.ts";
      write(config, program);
      write(target, "// oxlint-disable-next-line no-console\nconsole.log('hello');");
      const result = checkJson(app, { files: [target], status: 1 });
      assert.deepEqual(
        result.issues.map(({ rule, at }) => [rule, at.file, at.line]),
        [["bretelles/no-inline-config", target, 1]],
      );
      assert.equal(result.linters[0].failed, true);
      assert.deepEqual(result.warnings, []);
      write(config, program.replace("strict: true,", "strict: false,"));
      assert.deepEqual(checkJson(app, { files: [target] }).issues, []);
      assert.doesNotMatch(success(cli("rules")), /no-inline-config/);
      write(config, program.replace("strict: true,", 'strict: "off",'));
      assert.equal(cli("check", target).status, 2);
      write(target, "export {};");
    },
  );

  await t.test("rejects malformed guidelines at type check and at runtime", () => {
    write(config, program);
    success(types());
    write(config, program.replace('guideline:"Use named properties."', "guideline:42"));
    assert.notEqual(types().status, 0);
    assert.match(cli("check", file).stderr, /guideline/);
  });

  await t.test("JSON config preserves raw messages, unmapped errors and UTF-16 locations", () => {
    write(config, program);
    const first = cli("check", file, "--json");
    assert.equal(first.status, 1, first.stderr);
    const data = JSON.parse(first.stdout);
    assert.deepEqual(data.linters, [{ name: "oxlint", checked: 1, failed: true }]);
    assert.equal(data.issues.length, 2);
    const limit = data.issues.find((f) => f.rule === "max-params");
    assert.equal(limit.guideline, "Use named properties.");
    assert.equal(limit.message, limit.original.message);
    assert.match(limit.message, /3.*2/);
    assert.equal(limit.original.code, "eslint(max-params)");
    const passthrough = data.issues.find((f) => f.rule === "no-console");
    assert.equal(passthrough.guideline, undefined);
    assert.equal(passthrough.message, passthrough.original.message);
    assert.equal(data.warnings.length, 1);
    assert.equal(data.warnings[0].guideline, "Remove breakpoints before delivery.");
    assert.equal(data.warnings[0].severity, "warning");
    assert.deepEqual(data.warnings[0].at, { file, line: 2, column: prefix.length + 1 });
    assert.match(data.warnings[0].original.message, /debugger/);
    const human = cli("check", file).stdout;
    assert.match(human, /Native diagnostic .*3.*2[\s\S]*Project guideline .*Use named properties/);
  });
  await t.test("native config files remain lintable outside the plugin index", () => {
    write(
      "index.mjs",
      `import {definePlugin, defineRules, onFile} from "bretelles/plugin";
      export default definePlugin({name:"shop", sources: {include:["src/**"]}, rules: defineRules({
        path: {guideline:"Check the filename.",rule:onFile(() => undefined)}
      })});`,
    );
    write(
      ".oxlintrc.json",
      JSON.stringify({
        ...native,
        jsPlugins: ["./index.mjs"],
        rules: { ...native.rules, "shop/path": "error" },
      }),
    );
    write(
      config,
      `
        import { oxlint } from "bretelles/oxlint";
        export function debug() { console.log("in config"); }
        export default {
          linters: [oxlint()],
        };
        `,
    );
    write(file, "export const example = 1;");
    write("src/other.ts", "export {};");
    const only = cli("check", "./bretelles.config.ts", "--json");
    assert.equal(only.status, 1, only.stderr);
    const lint = JSON.parse(only.stdout);
    assert.equal(lint.index.selected, 0);
    assert.deepEqual(
      lint.issues.map(({ rule, at }) => [rule, at.file]),
      [["no-console", config]],
    );
    const mixed = cli("check", config, file, "--json");
    assert.equal(mixed.status, 1, mixed.stderr);
    const data = JSON.parse(mixed.stdout);
    assert.equal(data.index.selected, 1);
    assert.ok(data.linters[0].checked >= 2);
    assert.deepEqual(
      data.issues.map(({ rule, at }) => [rule, at.file]),
      [["no-console", config]],
    );
    assert.equal(cli("check", config, "src/missing.ts").status, 2);
    write(".oxlintrc.json", JSON.stringify(native));
  });

  await t.test("honors denyWarnings and reports stale guidance without failing clean lint", () => {
    write(config, program);
    write(file, "debugger;");
    assert.match(success(cli("check", file)), /Remove breakpoints/);
    write(config, program.replace("denyWarnings:false", "denyWarnings:true"));
    const strict = cli("check", file, "--json");
    assert.equal(strict.status, 1);
    assert.equal(JSON.parse(strict.stdout).warnings.length, 1);
    write(".oxlintrc.json", JSON.stringify({ ...native, overrides: [] }));
    const stale = cli("check", file);
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /warning.*max-params/);
    write(file, "export const valid = 1;");
    const clean = cli("check", file, "--json");
    assert.equal(clean.stderr, "");
    const configOnly = JSON.parse(success(clean));
    assert.equal(configOnly.configWarnings.length, 1);
    assert.match(configOnly.configWarnings[0].message, /max-params/);
    assert.deepEqual(configOnly.warnings, []);
    assert.equal(configOnly.linters[0].failed, false);
    const human = cli("check", file);
    assert.match(success(human), /0 errors\. 1 warning\./);
    assert.match(human.stderr, /warning.*max-params/);
    assert.equal(cli("check", file, "--architecture").status, 2);
  });
  await t.test("TS config suggests enabled overrides and omits disabled rule names", () => {
    renameSync(join(cwd, ".oxlintrc.json"), join(cwd, "original.json"));
    const typed = `import type native from "./oxlint.config.ts";\n${program.replace("oxlint({", "oxlint<typeof native>({")}`;
    write(
      "oxlint.config.ts",
      `
    import {defineConfig} from "oxlint";
    export default defineConfig({
      categories: {correctness:"off"},
      rules: {
        "no-console":"error", "no-debugger":"warn", "no-alert":"off",
        "max-params":["off",{max:2}], "no-eval":0, "no-new-func":"allow"
      },
      overrides:[
        {files:["**/demo.ts"],rules:{"max-params":["error",{max:2}]}},
        {files:["**/fixtures.ts"],rules:{"no-debugger":"off","no-restricted-imports":["off",{"paths":["demo"]}]}}
      ],
    } as const);
  `,
    );
    write(config, typed);
    success(types());
    write(file, "export function send(a:number,b:number,c:number){return a+b+c;}");
    const typedResult = cli("check", file, "--json");
    assert.equal(typedResult.status, 1, typedResult.stderr);
    assert.equal(JSON.parse(typedResult.stdout).issues[0]?.guideline, "Use named properties.");
    // Editor hints exclude explicitly disabled keys even though stale guidance is non-blocking.
    write(
      config,
      `${typed}
    import type {OxlintRuleName} from "bretelles/oxlint";
    type Hint = OxlintRuleName<typeof native>;
    const hints: Hint[] = [
      "no-alert",
      "no-eval",
      "no-new-func",
    ];
  `,
    );
    const disabled = types();
    assert.notEqual(disabled.status, 0);

    for (const name of ["no-alert", "no-eval", "no-new-func"])
      assert.ok(disabled.stdout.includes(`Type '"${name}"'`), disabled.stdout);
  });
  await t.test(
    "one typed config combines plugins, native rules and per-file review warnings",
    () => {
      unlinkSync(join(cwd, config));
      write(
        "shop.ts",
        `import { definePlugin, defineRules, maxParameters } from "bretelles/plugin";
      export const parameters = maxParameters({ max: 1, isExternal: s => s.callback });
      export default definePlugin({
        name: "shop",
        sources: { include: ["src/**"] },
        rules: defineRules({
          external: { guideline: "Check the caller.", rule: parameters.external },
        }),
      });`,
      );
      write(
        "routes.ts",
        `import { definePlugin, defineRules, onFile } from "bretelles/plugin";
      export default definePlugin({
        name: "routes",
        sources: { include: ["src/**"] },
        rules: defineRules({
          path: { guideline: "Use a named path.", rule: onFile(file => file === "src/other.ts" ? "Missing path." : undefined) },
          load: { guideline: "Check the loader.", rule: onFile(file => file === "src/callback.ts" ? "Check this callback." : undefined) },
        }),
      });`,
      );
      const source = `
      import { defineConfig } from "oxlint";
      import { defineBretelles } from "bretelles";
      import { configureRules, oxlint } from "bretelles/oxlint";
      import shop from "./shop.ts";
      import routes from "./routes.ts";
      export const configured = configureRules({
        "max-params": {rule:["error",{max:2}], guideline:"Use one named object."},
        "no-alert": "off",
      }, {
        plugins: [shop, routes], defaultSeverity: "error", review: ["shop/external", "routes/load"],
      });
      function expectType<T>(value: T) { return value; }
      expectType<"off">(configured.rules["no-alert"]);
      expectType<"warn">(configured.rules["shop/external"]);
      expectType<"error">(configured.rules["routes/path"]);
      expectType<keyof typeof configured.guidelines>("max-params");
      export default defineConfig({
        rules: configured.rules,
        jsPlugins: ["./shop.ts", "./routes.ts"],
        overrides: [{files:["src/callback.ts"], rules:{"max-params":["warn",{max:2}]}}],
      });
      export const bretelles = defineBretelles({
        linters: [oxlint(configured, { denyWarnings:true, reviewWarnings:["max-params"] })],
      });
      expectType<string>(bretelles.linters[0].name);
    `;
      write("oxlint.config.ts", source);
      write(file, "export function send(a:number,b:number,c:number){return a+b+c;}");
      success(types());
      // Shared presets must emit declarations using the package's public types.
      success(
        app.run([
          "node_modules/typescript/bin/tsc",
          "--ignoreConfig",
          "--declaration",
          "--emitDeclarationOnly",
          "--allowImportingTsExtensions",
          "--module",
          "NodeNext",
          "--target",
          "ES2024",
          "--strict",
          "--skipLibCheck",
          "--outDir",
          "declarations",
          "oxlint.config.ts",
        ]),
      );
      const loaded = success(app.run(["node_modules/oxlint/bin/oxlint", "--print-config"]));
      assert.deepEqual(JSON.parse(loaded).rules["max-params"], ["deny", { max: 2 }]);
      assert.doesNotMatch(loaded, /Use one named object/);
      assert.match(success(cli("rules", "oxlint/max-params")), /Use one named object/);
      const data = checkJson(app, { files: [file], status: 1 });
      assert.equal(data.issues[0]?.guideline, "Use one named object.");
      assert.deepEqual(data.reviews, []);
      const path = checkJson(app, { files: ["src/other.ts"], status: 1 });
      assert.equal(path.issues[0]?.rule, "routes/path");
      assert.equal(path.issues[0]?.guideline, "Use a named path.");
      write(
        "src/callback.ts",
        "export function send(a:number,b:number,c:number){return [a,b,c].map((x,i)=>x+i);}",
      );
      const overridden = checkJson(app, { files: ["src/callback.ts"] });
      assert.deepEqual(overridden.issues, []);
      assert.deepEqual(overridden.reviews.map(({ rule }) => rule).toSorted(), [
        "max-params",
        "routes/load",
        "shop/external",
      ]);
      const only = checkJson(app, { files: ["./oxlint.config.ts"] });
      assert.equal(only.index.selected, 0);
      assert.equal(only.linters[0].checked, 1);
      const mixed = checkJson(app, { files: ["oxlint.config.ts", file], status: 1 });
      assert.equal(mixed.index.selected, 1);
      assert.ok(mixed.linters[0].checked >= 2);
      assert.equal(mixed.issues[0]?.guideline, "Use one named object.");

      for (const typo of [
        source.replace('reviewWarnings:["max-params"]', 'reviewWarnings:["shop/externa"]'),
        source.replace('review: ["shop/external"', 'review: ["shop/externa"'),
      ]) {
        write("oxlint.config.ts", typo);
        const invalid = types();
        assert.notEqual(invalid.status, 0);
        assert.match(invalid.stdout, /"shop\/externa"/);
      }

      write("oxlint.config.ts", source.replace("max:2", 'max:"two"'));
      const invalid = types();
      assert.notEqual(invalid.status, 0);
      assert.match(invalid.stdout, /max|string|number/);
      unlinkSync(join(cwd, "shop.ts"));
      unlinkSync(join(cwd, "routes.ts"));
    },
  );

  await t.test("checks category defaults and explicit deactivation without generated types", () => {
    const category = `import {defineConfig} from "oxlint";
    export default defineConfig({categories:{correctness:"error"}});`;
    write("oxlint.config.ts", category);
    const map = `
    import { oxlint } from "bretelles/oxlint";
    export default {linters:[oxlint({
      "no-debugger":{guideline:"Remove breakpoints."},
      "no-alert":{guideline:"Remove alerts."},
    },{denyWarnings:true, disableNestedConfig:true})]};
  `;
    write(config, map);
    success(types());
    write(file, "export const valid = 1;");
    const info = JSON.parse(success(cli("check", file, "--json")));
    assert.equal(info.configWarnings.length, 1);
    assert.match(info.configWarnings[0].message, /no-alert/);
    write(file, "debugger;");
    const live = cli("check", file, "--json");
    assert.equal(live.status, 1, live.stderr);
    assert.equal(JSON.parse(live.stdout).issues[0].guideline, "Remove breakpoints.");
    write("oxlint.config.ts", category.replace('correctness:"error"', 'correctness:"off"'));
    const inactive = JSON.parse(success(cli("check", file, "--json")));
    assert.equal(inactive.configWarnings.length, 2);
    assert.deepEqual(inactive.issues, []);
  });
  await t.test("checks calls and lexical bindings with the native parser", () => {
    checkCalls(app, "oxlint");
  });

  await t.test("loads an import-only plugin in native Oxlint without a compiler", () => {
    write(
      "oxlint.config.ts",
      `export default {categories:{correctness:"off"},overrides:[{
        files:["ui/**"], jsPlugins:[{name:"store",specifier:"./shop.mjs"}], rules:{"store/boundary":"error"},
      }]};`,
    );
    checkImports(app, { adapter: "oxlint", alias: "store" });
    write(
      "oxlint.config.ts",
      `export default {categories:{correctness:"off"},jsPlugins:["./shop.mjs"],rules:{"shop/boundary":"off"}};`,
    );
    write("ui/view.js", 'import "../storage/query.js";');
    const disabled = checkJson(app, { files: ["ui/view.js"] });
    assert.deepEqual(disabled.issues, []);
    assert.equal(disabled.configWarnings, undefined);
    const inspection = JSON.parse(
      success(cli("rules", "--file", "ui/view.js", "oxlint/shop/boundary", "--json")),
    );
    assert.equal(inspection.rules[0].status, "disabled");
    assert.equal(inspection.rules[0].severity, undefined);
  });

  await t.test(
    "a plugin-only check shares its typed index and keeps incoming mixed imports in scope",
    () => {
      write(
        "package.json",
        JSON.stringify({
          private: true,
          type: "module",
          imports: { "#fees": { types: "./src/server/api.ts", import: "./src/client/api.ts" } },
        }),
      );
      const caller = "src/client/view.ts",
        target = "src/server/api.ts";
      write(target, "export interface Fee {} export declare const rate: number;");
      write("src/client/api.ts", "export const rate = 1;");
      write(
        caller,
        [
          'import { rate } from "#fees";',
          'import { type Fee, rate as alias } from "#fees";',
          'export { type Fee as Price, rate as cost } from "#fees";',
          'function local(require:Function){ return require("../server/api.js"); }',
          "export const ok=rate+alias;",
        ].join("\n"),
      );
      write(
        "project-plugin.ts",
        `
      import {definePlugin, defineRule, onImport, crossesBoundary} from "bretelles/plugin";
      const boundary = defineRule({
        name: "boundary", guideline: "Use the shared package.",
        rule: onImport(({from,to,phase}) =>
          crossesBoundary({from,to},["src/client/**","src/server/**"]) ? "Disallowed " + phase + " edge." : undefined,
        ),
      });
      export default definePlugin({ name:"shop", rules:[boundary],
        sources:{include:["src/client/**","src/server/**"]},
      });
    `,
      );
      write(
        "oxlint.config.ts",
        `export default {categories:{correctness:"off"},jsPlugins:["./project-plugin.ts"],rules:{"shop/boundary":"error"}};`,
      );
      write(
        config,
        `
      import {defineBretelles} from "bretelles";
      import {oxlint} from "bretelles/oxlint";
      export default defineBretelles({ linters:[oxlint()] });
    `,
      );
      success(types());
      assert.match(success(cli("rules", "oxlint/shop/boundary")), /shared package/);
      const outgoing = checkJson(app, { files: [caller], status: 1 });
      assert.deepEqual(
        outgoing.issues.map((i) => [i.at.line, i.message]),
        [
          [2, "Disallowed type edge."],
          [3, "Disallowed type edge."],
        ],
      );
      const incoming = checkJson(app, { files: [target], status: 1 });
      assert.equal(outgoing.linters[0].checked, 1);
      assert.equal(incoming.linters[0].checked, 2);
      assert.deepEqual(incoming.issues, outgoing.issues);
      assert.ok(
        incoming.issues.every(
          (i) =>
            i.at.file === caller &&
            i.message === "Disallowed type edge." &&
            i.guideline === "Use the shared package.",
        ),
      );
      write(caller, 'import {rate} from "#fees"; export const ok = rate;');
      assert.deepEqual(checkJson(app, { files: [target] }).issues, []);
    },
  );

  await t.test(
    "Oxlint reports a missing registration on its declaration when checking the registry",
    () => {
      write(
        "oxlint.config.ts",
        `export default {categories:{correctness:"off"},jsPlugins:["./shop.mjs"],rules:{"shop/routes":"error"}};`,
      );
      checkProject(app, "oxlint");
    },
  );
  await t.test(
    "a scoped CLI error points to the public API and disappears when the caller uses it",
    () => {
      const helper = "features/catalog/price.ts";
      const view = "features/cart/total.ts";
      write(helper, "export const price = () => 25;");
      write(
        "features/catalog/price.api.ts",
        [
          'import {price as raw} from "./price.ts";',
          "export function unitPrice() { return raw(); }",
        ].join("\n"),
      );
      write(view, 'import {price} from "../catalog/price.ts"; console.log(price());');
      write(
        "entries.ts",
        `
        import {definePlugin, defineRules, publicEntries} from "bretelles/plugin";
        export default definePlugin({
          name: "shop",
          sources: { include:["features/**"] },
          rules: defineRules({
            private: {
              guideline: "Use the catalog API.",
              rule: publicEntries({groupBy:"features/*",entries:"**/*.api.ts"}),
            },
          }),
        });
      `,
      );
      write(
        "oxlint.config.ts",
        'export default {categories:{correctness:"off"},jsPlugins:["./entries.ts"],rules:{"shop/private":"error"}};',
      );
      write(
        config,
        `
        import {defineBretelles} from "bretelles";
        import {oxlint} from "bretelles/oxlint";
        export default defineBretelles({ linters: [oxlint()] });
      `,
      );
      success(types());
      const broken = cli("check", "--json", helper);
      assert.equal(broken.status, 1, broken.stderr);
      const { issues, linters } = JSON.parse(broken.stdout);
      assert.equal(linters[0].checked, 3);
      assert.equal(issues.length, 1);
      assert.equal(issues[0].at.file, view);
      assert.equal(issues[0].rule, "shop/private");
      assert.equal(
        issues[0].guideline,
        "Use the catalog API.\nInspect features/catalog/price.api.ts:1. This entry imports price. It declares unitPrice.",
      );
      assert.match(
        cli("check", view).stdout,
        /Use the catalog API\.\n  Inspect features\/catalog\/price\.api\.ts:1.*unitPrice/,
      );
      write(view, 'import {unitPrice} from "../catalog/price.api.ts"; console.log(unitPrice());');
      success(cli("check"));
      assert.equal(success(app.run([view])).trim(), "25");
    },
  );

  await t.test("one plugin runs a helper and preserves Oxlint options, hooks and fixes", () => {
    const literalFile = "src/literal.ts";
    write("src/old.ts", "export const value = 1;");
    write("src/catalog.ts", "export const value = 2;");
    write(literalFile, 'export { value } from "./old.ts";\n');
    write(
      "literal-plugin.ts",
      `
      import { defineRule as defineOxlintRule, type Plugin } from "@oxlint/plugins";
      import { definePlugin, defineRules, onImport } from "bretelles/plugin";
      const rename = defineOxlintRule({
        meta: {
          type: "suggestion",
          schema: [{ type: "string" }],
          defaultOptions: ["fallback"],
          fixable: "code",
          hasSuggestions: true,
          messages: { rename: "Rename to {{name}}.", delete: "Delete the declaration." },
        },
        createOnce(context) {
          let active = false;
          return {
            before() { active = true; },
            after() { active = false; },
            Literal(node) {
              if (!active || node.value !== "./old.ts") return;
              const name = String(context.options[0]);
              context.report({
                node, messageId: "rename", data: { name },
                fix: fixer => fixer.replaceText(node, JSON.stringify(name)),
                suggest: [{messageId: "delete", fix: fixer => fixer.remove(node)}],
              });
            }
          };
        }
      });
      const plugin = definePlugin({
        name: "shop",
        rules: defineRules({
          legacy: {
            guideline: "Use the public entry.",
            rule: onImport(({ to }) => to === "src/old.ts" ? "Legacy import." : undefined),
          },
          rename: { guideline: "Use the catalog name.", rule: rename },
        }),
      });
      const checked: Plugin = plugin;
      export default plugin;
    `,
    );
    write(
      "oxlint.config.ts",
      `
      export default {
        categories: { correctness: "off" },
        jsPlugins: ["./literal-plugin.ts"],
        rules: { "shop/legacy": "warn", "shop/rename": ["error", "./catalog.ts"] },
      };
    `,
    );
    write(
      config,
      `
      import {defineBretelles} from "bretelles";
      import {oxlint} from "bretelles/oxlint";
      export default defineBretelles({linters: [oxlint()]});
    `,
    );
    success(types());
    const report = checkJson(app, { files: [literalFile], status: 1 });
    assert.deepEqual(
      report.warnings.map(({ rule, message, guideline }) => [rule, message, guideline]),
      [["shop/legacy", "Legacy import.", "Use the public entry."]],
    );
    assert.deepEqual(
      report.issues.map(({ rule, message, guideline }) => [rule, message, guideline]),
      [["shop/rename", "Rename to ./catalog.ts.", "Use the catalog name."]],
    );
    success(app.run(["node_modules/oxlint/bin/oxlint", "--fix", literalFile]));
    assert.equal(
      readFileSync(join(cwd, literalFile), "utf8"),
      'export { value } from "./catalog.ts";\n',
    );
    const fixed = checkJson(app, { files: [literalFile] });
    assert.deepEqual(fixed.issues, []);
    assert.deepEqual(fixed.warnings, []);
  });

  await t.test(
    "the published method decorator example runs as a native rule and only reviews long GET handlers",
    () => {
      write("routes.ts", app.example("PLUGINS.md", "const handler = defineRule("));
      write(
        "oxlint.config.ts",
        `
      export default { categories:{correctness:"off"},jsPlugins:["./routes.ts"],rules:{"routes/handler":"warn"} };
    `,
      );
      write(
        config,
        `import {oxlint} from "bretelles/oxlint";
      export default {linters:[oxlint({}, {denyWarnings:true,reviewWarnings:["routes/handler"]})]};`,
      );
      success(types());
      const controller = "src/controller.ts";
      write(
        controller,
        [
          "class Controller {",
          "  @Get() list(a,b,c) {}",
          "  @Get() find(a,b) {}",
          "  @Post() save(@Body() a,b,c) {}",
          "  other(a,b,c) {}",
          "}",
        ].join("\n"),
      );
      const data = checkJson(app, { files: [controller] });
      assert.equal(data.index, null);
      assert.deepEqual(
        data.reviews.map((d) => [d.rule, d.at.line]),
        [["routes/handler", 2]],
      );
      unlinkSync(join(cwd, controller));
    },
  );

  await t.test("finds incoming violations from nested configs and respects native ignores", () => {
    checkNested(app, { adapter: "oxlint" });
  });
});
