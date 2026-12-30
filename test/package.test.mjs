import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { config, createConsumer, success } from "./helpers/consumer.mjs";

await test("Installed Bretelles package", async (t) => {
  using app = createConsumer();
  const { cwd, pkg, cli, run, write, types } = app;
  const baseline = "architecture.baseline.json";
  cpSync(new URL("./consumer/src", import.meta.url), join(cwd, "src"), { recursive: true });

  await t.test("ships only the public SDK, CLI and adapters without project policy", () => {
    const packed = readdirSync(join(cwd, "node_modules/bretelles"), { recursive: true });
    assert.deepEqual(
      packed.filter((file) =>
        /(?:bretelles|oxlint)\.config|\.test\.|(^|[\\/])(?:scripts|bretelles|test)[\\/]/.test(file),
      ),
      [],
    );
    assert.equal(pkg.name, "bretelles");
    assert.deepEqual(Object.keys(pkg.bin), ["bretelles"]);
    assert.notEqual(pkg.private, true);
    assert.equal(pkg.license, "MIT");
    assert.ok(packed.includes("LICENSE"));
    assert.ok(packed.includes("README.md"));
    assert.deepEqual(Object.keys(pkg.exports), [
      ".",
      "./testing",
      "./oxlint",
      "./eslint",
      "./bun",
      "./plugin",
      "./formats",
      "./files",
      "./signatures",
    ]);
    assert.match(success(cli("--help")), /bretelles\.config\.ts.*oxlint\.config\.ts/);
    const missing = cli("check");
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /bretelles\.config\.ts.*oxlint\.config\.ts/);
    assert.equal(success(run(["src/composition/main.ts"])).trim(), "250");
  });

  await t.test(
    "only the chosen config in the calling directory supplies Bretelles rules",
    (context) => {
      const native = "oxlint.config.ts";
      context.after(() => unlinkSync(join(cwd, native)));
      write(native, "export default { rules: [] };");
      const missing = cli("rules");
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /"bretelles" export.*oxlint\.config\.ts/);

      write(native, 'export const bretelles = { rules: "invalid" };');
      assert.equal(cli("check").status, 2);
      write(
        native,
        'import {oxlint} from "bretelles/oxlint"; export const bretelles = {linters:[oxlint({inline:{guideline:"Inline."}})]};',
      );
      write("src/oxlint.config.ts", 'throw new Error("Do not load the scan target.");');
      context.after(() => unlinkSync(join(cwd, "src", native)));
      success(cli("explain", "--root", "src"));
      assert.match(success(cli("rules")), /oxlint\/inline/);

      write(
        config,
        'import {oxlint} from "bretelles/oxlint"; export default { strict:false, linters:[oxlint({local:{guideline:"Local."}})] };',
      );
      context.after(() => unlinkSync(join(cwd, config)));
      assert.deepEqual(JSON.parse(success(cli("rules", "--json"))).rules, [
        { name: "oxlint/local", linter: "oxlint", guideline: "Local." },
      ]);
      write(native, 'throw new Error("Do not evaluate an unrelated linter config.");');
      write(
        config,
        'import {eslint} from "bretelles/eslint"; export default {linters:[eslint({local:{guideline:"Local."}})]};',
      );
      assert.match(success(cli("rules")), /eslint\/local/);
    },
  );

  await t.test(
    "component builders and rules work without installing unused compilers",
    (context) => {
      write(
        config,
        `
import {defineBretelles,readProject} from "bretelles";
import {astro,svelte,vue} from "bretelles/formats";
import {eslint} from "bretelles/eslint";
import {noImports} from "bretelles/plugin";
import {runLint} from "bretelles/testing";
const formats=[vue(),svelte(),astro()];
const config=defineBretelles({formats,linters:[eslint()]});
export default config;
export const boundary=noImports(({edge,importsRuntime})=>
  edge.region?.role==="client" && importsRuntime("src/server/**")
);
export const lint=()=>runLint(eslint(),{formats,files:{}});
export const scan=()=>readProject({formats});
// @ts-expect-error The format must come from the supported set.
const bad=()=>defineBretelles({formats:[{name:"widget"}],linters:[eslint()]});
// @ts-expect-error A Vue setup script cannot be Astro frontmatter.
export const impossible=noImports(({edge})=>edge.region?.format==="vue" && edge.region.role==="server");
`,
      );
      context.after(() => unlinkSync(join(cwd, config)));
      success(types());
      success(cli("rules", "--json"));
      success(cli("explain", "--json", "src"));
      success(
        run([
          "--input-type=module",
          "-e",
          `
      import assert from "node:assert/strict";
      import {defineBretelles} from "bretelles";
      import config from "./bretelles.config.ts";
      assert.deepEqual(JSON.parse(JSON.stringify(config.settings)),{bretelles:{formats:[{name:"vue"},{name:"svelte"},{name:"astro"}]}});
      assert.deepEqual(defineBretelles(config).settings,config.settings);
      assert.throws(()=>config.formats.push({name:"astro"}));
      assert.throws(()=>config.formats[0].name="astro");
      for (const formats of [null,["vue"],[{}],[{name:"other"}],[config.formats[0],config.formats[0]]])
        assert.throws(()=>defineBretelles({...config,formats}));
    `,
        ]),
      );
    },
  );

  await t.test("keeps agent-facing JSDoc in the installed declarations", () => {
    const dist = join(cwd, "node_modules/bretelles/dist");

    for (const [module, symbol] of [
      ["plugin/define", "definePlugin"],
      ["plugin/define", "defineRule"],
      ["plugin/project.public", "onProject"],
      ["plugin/imports", "onImport"],
      ["plugin/graph.public", "findCycles"],
      ["plugin/graph.public", "cycleFiles"],
      ["plugin/scope.public", "importers"],
      ["plugin/contract", "relatedFiles"],
      ["plugin/references.public", "referenceFiles"],
      ["checks/consumers", "consumerTargets"],
      ["plugin/references.public", "findReferenceIssues"],
      ...["crossesBoundary", "readModule", "resolveImport", "getExports", "getReferences"].map(
        (name) => ["plugin/modules.public", name],
      ),
      ["plugin/define", "defineRules"],
      ["plugin/local", "onEach"],
      ["checks/site.public", "importsRuntime"],
      ["plugin/dependencies", "firstMatchingImport"],
      ["plugin/dependencies", "importsFrom"],
      ["checks/signatures", "mayHaveExternalSignature"],
      ["checks/missing", "missingImports"],
      ["checks/references", "referencedOnce"],
      ["plugin/dependencies", "noImports"],
      ["plugin/dependencies", "noRuntimeImport"],
      ["checks/consumers", "exportsUsedOnlyBy"],
      ["engine/project/source-globs.public", "importsOnly"],
      ["plugin/dependencies", "onlyImportedBy"],
      ["plugin/dependencies", "onlyImports"],
      ["checks/import-targets", "ModuleTarget"],
      ["plugin/local", "noForwarding"],
      ["plugin/local", "noGlobals"],
      ["plugin/local", "maxParameters"],
      ["plugin/callbacks", "noCallsInCallback"],
      ["plugin/callbacks", "noReceiverInCallback"],
      ["plugin/call-order", "requireCallOrder"],
      ["plugin/dependencies", "importsAcross"],
      ["plugin/dependencies", "publicEntries"],
      ["checks/files", "requireFiles"],
      ["checks/cycles", "noCycles"],
      ["engine/model/contract.public", "indirect"],
      ["engine/project/source-globs.public", "pathsOnly"],
      ["project", "selectedModules"],
      ["config", "defineBretelles"],
      ["formats/contract.public", "vue"],
      ["formats/contract.public", "svelte"],
      ["formats/contract.public", "astro"],
      ["engine/scan.public", "treatRootAsPackage"],
      ["engine/project/source-globs.public", "analyze"],
      ["project", "imports"],
      ["engine/model/contract.public", "signatures"],
      ["diagnostics", "guideline"],
      ["linters/adapter.public", "denyWarnings"],
      ["definitions/testing.public", "runLint"],
      ...["oxlint", "eslint", "bun"].map((name) => [`adapters/${name}`, name]),
    ]) {
      const declarations = readFileSync(join(dist, `${module}.d.ts`), "utf8");
      const documented = Array.from(
        declarations.matchAll(/\/\*\*(?:(?!\*\/)[\s\S])+\*\/\s*([^\n]+)/g),
      );
      assert.ok(
        documented.some((match) => new RegExp(`\\b${symbol}\\b`).test(match[1])),
        `Missing documentation for ${module}.${symbol}`,
      );
    }
  });

  await t.test(
    "exposes typed native helpers in the archive without requiring a linter for discovery",
    () => {
      write(
        config,
        `
import { defineBretelles } from "bretelles";
import { eslint } from "bretelles/eslint";
import { definePlugin, defineRules, maxParameters, exportsUsedOnlyBy, firstMatchingImport, noRuntimeImport, noCycles, onlyImportedBy } from "bretelles/plugin";
import { childFolder } from "bretelles/files";
import { mayHaveExternalSignature } from "bretelles/signatures";

const cart = defineRules({
  "checkout": {
    guideline: "Ask for prices through the catalog contract.",
    rule: noRuntimeImport({ from: "src/cart/**", to: "src/catalog/service.ts", member: "createCatalogService" }),
  },
  "view": {
    guideline: "Build the catalog service in composition.",
    rule: onlyImportedBy("src/catalog/service.ts", "src/composition/**"),
  },
});
const parameters = maxParameters({ max: 2, isExternal: mayHaveExternalSignature });
const architecture = defineRules({
  "consumers": {
    guideline: "Keep helpers under tests.",
    rule: exportsUsedOnlyBy({ from: "src/**", by: "tests/**" }),
  },
  "cycles": {
    guideline: "Extract a shared module.",
    rule: noCycles({ groupBy: file => childFolder("src", file), includeTypes: true }),
  },
  "signatures": {
    guideline: "Use a named input.",
    rule: parameters.internal,
  },
  "external-signatures": {
    guideline: "Confirm the caller requires this signature.",
    rule: parameters.external,
  },
});
const sources = { importsOnly: ["tests/**"] };
export const plugin = definePlugin({ name: "app", sources, rules: [...firstMatchingImport(cart), ...architecture] });
export default defineBretelles({linters: [eslint()] });
`,
      );
      write(
        "eslint.config.mjs",
        'import {plugin} from "./bretelles.config.ts"; export default [{plugins:{app:plugin}}];',
      );
      success(types());
      assert.match(
        success(cli("rules", "eslint/app/view")),
        /Build the catalog service in composition/,
      );
      assert.equal(JSON.parse(success(cli("rules", "--json"))).rules.length, 7);
      assert.match(
        success(cli("rules", "eslint/app/checkout")),
        /Ask for prices through the catalog contract/,
      );
      unlinkSync(join(cwd, "eslint.config.mjs"));
    },
  );

  await t.test(
    "only registered Bretelles plugins contribute advice, including across flat config entries",
    (context) => {
      const file = "eslint.config.mjs";
      context.after(() => unlinkSync(join(cwd, file)));
      write(
        config,
        'import {eslint} from "bretelles/eslint"; export default {strict:false, linters:[eslint()]};',
      );
      write(
        file,
        `
      import {definePlugin,defineRules} from "bretelles/plugin";
      const rules = defineRules({page: {guideline:"Use the router.",rule(){throw new Error("No visitors during discovery.");}}});
      const unused = definePlugin({name:"unused",rules});
      const ordinary = {meta:{name:"ordinary"},rules:{},guidelines:unused.guidelines};
      const active = definePlugin({name:"owned",sources:{from:"git"},rules});
      export default await Promise.resolve([
        {plugins:{ordinary}},
        {plugins:{shop:active}},
        {files:["**/*.js"],plugins:{shop:active}},
      ]);
    `,
      );
      assert.deepEqual(JSON.parse(success(cli("rules", "--json"))).rules, [
        {
          name: "eslint/shop/page",
          linter: "eslint",
          guideline: "Use the router.",
          configFile: file,
        },
      ]);
    },
  );

  await t.test("native plugin callbacks return typed, synchronous findings", () => {
    const imports =
      'import { onImport, onProject, findCycles, findReferenceIssues, noCallsInCallback, noReceiverInCallback, requireCallOrder } from "bretelles/plugin";';
    const valid = `
      ${imports}
      const options = { groupBy: (file: string) => file.split("/")[0], includeTypes: true, followReexports: true };
      const of = { from: "@xstate/react", names: ["useSelector"] } as const;
      noCallsInCallback({ of, argumentIndex: 1, methods: ["send"] as const });
      noReceiverInCallback({ method: "transaction" });
      requireCallOrder({ property: "plugins", before: { name: "assets" }, after: { from: "cloud", name: "worker" } });
      onImport(({ to, kind, phase }) =>
        to.endsWith(".private.ts") ? [kind.toUpperCase(), phase.toUpperCase()].join(" ") : undefined);
      onProject(({ project }) => findCycles(project, options));
      onProject(function* ({ project }) {
        yield* findReferenceIssues(project, {
          from: "pages/**",
          createdBy: { file: "api.ts", name: "definePage" },
          in: { file: "app.ts", name: "routes" },
          count: 1,
        });
      });
    `;
    write(config, valid);
    success(types());
    write(
      config,
      `${valid}
      onProject(({ project }) => findCycles(project, options)
        .filter(issue => issue.kind === "cycle")
        .map(issue => ({ ...issue, message: issue.cycle.path.join(" -> ") })));
    `,
    );
    success(
      run([
        "node_modules/typescript/bin/tsc",
        "-p",
        "tsconfig.json",
        "--lib",
        "ES2025,ESNext.Disposable",
      ]),
    );

    const invalid = [
      'noCallsInCallback({ of: { names: ["useEffect"] }, methods: ["retry"] });',
      'noReceiverInCallback({ method: "transaction", argumentIndex: "first" });',
      'requireCallOrder({ property: "plugins", before: { name: "assets" } });',
      "onImport(() => true);",
      "onImport(({ report }) => undefined);",
      "onImport(async () => 'violation');",
      "onProject(() => {});",
      "onProject(async () => []);",
      "onProject(() => [{ message: 'missing location' }]);",
      "onProject(function* () { return ['lost']; });",
      "onProject(({ report }) => []);",
    ];
    write(config, [imports, ...invalid].join("\n"));
    const broken = types();
    assert.notEqual(broken.status, 0);

    for (const [index, call] of invalid.entries())
      assert.ok(broken.stdout.includes(`${config}(${index + 2},`), `${call}\n${broken.stdout}`);
  });

  await t.test("requires a non-empty linter list and rejects the standalone API", () => {
    const prefix =
      'import { defineBretelles } from "bretelles"; import {oxlint} from "bretelles/oxlint";';

    for (const options of ["{}", "{ linters: [] }", "{ linters: [oxlint({})], rules: [] }"]) {
      write(config, `${prefix}export default defineBretelles(${options});`);
      assert.notEqual(types().status, 0);
      const invalid = cli("rules");
      assert.equal(invalid.status, 2);
      assert.match(invalid.stderr, /at least one linter|native plugin/);
    }

    write(config, `${prefix}export default defineBretelles({ linters: [oxlint({})] });`);

    for (const args of [
      ["--architecture"],
      ["--ratchet"],
      ["--base", "HEAD"],
      ["--baseline", "init"],
    ]) {
      const result = cli("check", ...args);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Unknown option/);
    }

    assert.equal(existsSync(join(cwd, baseline)), false);
    const removed = success(
      run([
        "--input-type=module",
        "-e",
        'import * as api from "bretelles"; import * as testing from "bretelles/testing"; console.log(JSON.stringify([...Object.keys(api),...Object.keys(testing)]));',
      ]),
    );

    for (const name of [
      "defineRule",
      "defineRules",
      "inspect",
      "check",
      "on",
      "testProject",
      "testRule",
    ])
      assert.ok(!JSON.parse(removed).includes(name));
  });

  await t.test("rules lists conventions without scanning files or running linters", () => {
    write(
      config,
      'import {oxlint} from "bretelles/oxlint"; export default {strict:false, linters:[oxlint({})]};',
    );
    assert.deepEqual(JSON.parse(success(cli("rules", "--json"))), { rules: [] });
    write(
      config,
      'import {oxlint} from "bretelles/oxlint"; export default {sources:{include:["no-matches/**"]},linters:[oxlint({"no-console":{guideline:"Use the logger."}})]};',
    );
    assert.deepEqual(JSON.parse(success(cli("rules", "--json"))).rules, [
      { name: "oxlint/no-console", linter: "oxlint", guideline: "Use the logger." },
      {
        name: "bretelles/no-inline-config",
        guideline:
          "Remove the inline lint directive. Scope the setting to this path with `files` in ESLint or `overrides` in Oxlint.",
      },
    ]);
    const single = success(cli("rules", "oxlint/no-console"));
    assert.match(single, /catalog.*rules --file/);
    assert.match(single, /Use the logger/);
    assert.equal(cli("rules", "shop/typo").status, 2);
    assert.equal(cli("rules", "shop/view", "another").status, 2);
  });

  await t.test("reports missing linters and never runs them against an untrusted root", () => {
    for (const [linter, label] of [
      ["oxlint", "Oxlint"],
      ["eslint", "ESLint"],
    ]) {
      write(
        config,
        `import { ${linter} } from "bretelles/${linter}";
        export default {linters:[${linter}({})]};`,
      );
      const missing = cli("check", "src");
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, new RegExp(`Install ${label}`));
      assert.match(cli("check", "--root", "src").stderr, /trusted checkout/);
    }
  });

  await t.test(
    "combines linter results and identifies which instruction wins over native advice",
    () => {
      write(
        config,
        `
      function linter(name, severity) {
        const original = {message:"Promise returned. Add void to ignore.",help:"Ignore the result."};
        const issue = {
          linter:name,rule:"promises",severity,original,at:{file:"src/cart/contract.ts",line:1,column:1},
          message:original.message,guideline:"Await the operation or return its promise.",
        };
        return {name,run:()=>({checked:1,failed:severity==="error",findings:[issue]})};
      }
      export default {linters:[linter("first","error"),linter("second","warning")]};
    `,
      );
      const raw = cli("check", "--json");
      assert.equal(raw.status, 1);
      const data = JSON.parse(raw.stdout);
      assert.deepEqual(
        data.linters.map((linter) => linter.failed),
        [true, false],
      );
      assert.equal(data.issues[0].original.help, "Ignore the result.");
      assert.equal(data.issues[0].guideline, "Await the operation or return its promise.");
      assert.equal(data.warnings[0].linter, "second");
      const human = cli("check").stdout;
      assert.match(
        human,
        /Native diagnostic \(context only\).*Add void.*\n  Project guideline \(takes precedence\).*Await the operation/,
      );
      assert.doesNotMatch(human, /Ignore the result/);
    },
  );

  await t.test(
    "inspects import resolution without loading target config or running a linter",
    () => {
      write(
        config,
        'import {oxlint} from "bretelles/oxlint"; export default {linters:[oxlint({})]};',
      );
      write("src/bretelles.config.ts", 'throw new Error("Never execute the scan target.");');
      success(cli("explain", "--root", "src"));
      assert.equal(JSON.parse(success(cli("explain", "--json", "src/cart"))).sources.length, 2);
      const trace = JSON.parse(success(cli("--trace-imports", "--json", "src/cart/contract.ts")));
      assert.equal(trace.dependencies[0].target, "src/catalog/contract.ts");
      write("src/oxlint.config.ts", 'throw new Error("Never execute the scan target.");');
      const external = JSON.parse(success(cli("explain", "--json", "--root", "src")));
      assert.equal(external.index.basis, "projection");
      assert.match(success(cli("--trace-imports", "--root", "src")), /projection/i);

      write(
        config,
        `
        import {defineBretelles} from "bretelles";
        import {vue} from "bretelles/formats";
        import {oxlint} from "bretelles/oxlint";
        export default defineBretelles({formats:[vue()],linters:[oxlint()]});`,
      );
      write("src/Page.vue", "<template>Hello</template>");
      write(
        "src/node_modules/@vue/compiler-dom/index.js",
        'throw new Error("Untrusted compiler");',
      );
      const missing = cli("explain", "--root", "src");
      assert.equal(missing.status, 2, missing.stdout);
      assert.match(missing.stderr, /Page\.vue.*Install @vue\/compiler-dom/);
      assert.doesNotMatch(missing.stderr, /Untrusted compiler/);
    },
  );
});
