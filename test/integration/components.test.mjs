import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { compile } from "svelte/compiler";
import { BindingTypes, compile as compileVue } from "@vue/compiler-dom";
import { bunTests, createConsumer, success } from "../helpers/consumer.mjs";

const packages = {
  eslint: "10.17.0",
  oxlint: "1.98.0",
  "@typescript-eslint/parser": "8.79.0",
  "@vue/compiler-dom": "3.5.48",
  "vue-eslint-parser": "10.5.1",
  svelte: "5.64.0",
  "@astrojs/compiler-rs": "0.5.3",
  "eslint-plugin-vue": "10.14.0",
  "eslint-plugin-svelte": "3.24.1",
  "eslint-plugin-astro": "3.2.3",
};

// The native TypeScript parser uses TS 6. The published package owns its TS 7 compiler.
const consumer = createConsumer(
  Object.entries(packages).map(([name, version]) => `${name}@${version}`),
  { typescript: "6.0.3" },
);
after(() => consumer[Symbol.dispose]());
consumer.write(
  "api.mjs",
  `
export {defineBretelles,readProject} from "bretelles";
export {vue, svelte, astro} from "bretelles/formats";
export {oxlint} from "bretelles/oxlint";
export {createFixture,runLint} from "bretelles/testing";
`,
);
const { defineBretelles, readProject, vue, svelte, astro, oxlint, createFixture, runLint } =
  await import(pathToFileURL(join(consumer.cwd, "api.mjs")).href);
const installed = { root: consumer.cwd, dependencies: ["bretelles", ...Object.keys(packages)] };
const formats = [vue(), svelte(), astro()];
const sources = { include: ["src/**"] };
const db = "src/server/db.js";
const all = "shop/no-raw-db";
const client = "shop/no-client-db";
const strictRule = "bretelles/no-inline-config";
const policy = `
import {definePlugin, defineRules, noImports} from "bretelles/plugin";
export default definePlugin({
  name: "shop",
  sources: {},
  rules: defineRules({
    "no-raw-db": {
      guideline: "Use the loader.",
      rule: noImports({ from: "src/views/**", to: "src/server/**" })
    },
    "no-client-db": {
      guideline: "Keep DB access in the frontmatter.",
      rule: noImports(({edge, importsRuntime}) =>
        edge.region?.role === "client" && importsRuntime("src/server/db.js")
      )
    }
  })
});`;

function project({
  host,
  sourceOptions = sources,
  rule = all,
  overrides = [],
  extra = "",
  strict = true,
  plugin = true,
  flavor = host === "bun" ? "oxlint" : host,
}) {
  const adapter = host === "bun" ? `bun({}, {flavor: "${flavor}"})` : `${host}()`;
  const config = `import {defineBretelles} from "bretelles";
import {vue, svelte, astro} from "bretelles/formats";
import {${host}} from "bretelles/${host}";
export default defineBretelles({
  formats:[vue(),svelte(),astro()], sources:${JSON.stringify(sourceOptions)},
  linters:[${adapter}], strict:${strict}
});`;
  const rules = { ...(plugin && { [rule]: "error" }), "no-debugger": "error" };
  const eslint = `
import vue from 'eslint-plugin-vue';
import svelte from 'eslint-plugin-svelte';
import astro from 'eslint-plugin-astro';
import ts from '@typescript-eslint/parser';
import shop from './policy.mjs';
import project from './bretelles.config.ts';
export default [
  ...vue.configs['flat/base'],
  ...svelte.configs.base,
  ...astro.configs.base,
  {files:['**/*.vue'],languageOptions:{parserOptions:{parser:ts}},rules:{'vue/no-v-html':'error'}},
  {files:['**/*.svelte'],languageOptions:{parserOptions:{parser:ts}},rules:{'svelte/no-at-html-tags':'error'}},
  {files:['**/*.astro'],rules:{'astro/no-set-html-directive':'error'}},
  {files:['**/*.{vue,svelte,astro,js,ts}'],settings:project.settings, plugins:${plugin ? "{shop}" : "{}"},rules:${JSON.stringify(rules)}},
  ...${JSON.stringify(overrides)}, ${extra}
];`;
  const native = JSON.stringify({
    categories: { correctness: "off" },
    settings: defineBretelles({ formats, sources: sourceOptions, linters: [oxlint()] }).settings,
    jsPlugins: plugin ? ["./policy.mjs"] : [],
    rules,
    overrides,
  });

  return {
    ".gitignore": "node_modules/\n",
    "package.json": '{"private":true,"type":"module"}',
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        allowJs: true,
        moduleResolution: "bundler",
        module: "esnext",
        paths: { "@/*": ["./src/*"] },
      },
    }),
    "bretelles.config.ts": config,
    "policy.mjs": policy,
    [flavor === "eslint" ? "eslint.config.mjs" : ".oxlintrc.json"]:
      flavor === "eslint" ? eslint : native,
    [db]: "export function db(){ return 'orders'; }\n",
  };
}

function compareIssues(a, b) {
  return String(a).localeCompare(String(b), "en");
}

function fixture(options, contents) {
  const app = createFixture({
    ...installed,
    dependencies: [...installed.dependencies, ...(options.dependencies ?? [])],
    files: { ...project(options), ...contents },
  });
  function cli(...args) {
    const command = join(consumer.cwd, "node_modules/bretelles", consumer.pkg.bin.bretelles);
    const result = spawnSync(process.execPath, [command, ...args, "--json"], {
      cwd: app.root,
      ...(options.preload && {
        env: {
          ...process.env,
          NODE_OPTIONS: `--import=${pathToFileURL(join(app.root, options.preload)).href}`,
        },
      }),
      encoding: "utf8",
      timeout: 60_000,
    });

    if (result.error) throw result.error;

    return result;
  }

  return {
    ...app,
    [Symbol.dispose]: () => app[Symbol.dispose](),
    cli,
    write(name, text) {
      writeFileSync(join(app.root, name), text);
    },
    check(files = [], status = 1) {
      const result = cli("check", ...files);
      assert.equal(result.status, status, result.stderr + result.stdout);

      return JSON.parse(result.stdout)
        .issues.map(({ rule, at }) => [rule, at.file, at.line, at.column])
        .toSorted(compareIssues);
    },
  };
}

const message = `const message = "📦 // eslint-disable no-debugger";`;
const body = `import { db } from '../server/db.js';
// eslint-disable-next-line no-debugger
debugger;
db();`;
const scripts = {
  vue: `<script lang="ts">${message}</script>
<script setup lang="ts">
${body}
</script>
<template><p>{{ message }}</p></template>`,
  svelte: `<script module lang="ts">${message}</script>
<script lang="ts">
${body}
</script>
<p>{message}</p>`,
  astro: `---
${message}
---
<p>{message}</p>
<script>
${body}
</script>`,
};
const templates = {
  vue: `<script setup>const html = "<em>Title</em>";</script>
<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div v-html="html"></div>
</template>`,
  svelte: `<script>const html = "<em>Title</em>";</script>
<!-- eslint-disable-next-line svelte/no-at-html-tags -->
{@html html}`,
  astro: `---
const html = "<em>Title</em>";
---
<!-- eslint-disable-next-line astro/no-set-html-directive -->
<div set:html={html}></div>`,
};
const decoys = {
  vue: `<script setup>${message}</script><template><pre>// eslint-disable no-debugger</pre></template>`,
  svelte: `<script>${message}</script><pre>// eslint-disable no-debugger</pre>`,
  astro: `---
${message}
---
<pre>// eslint-disable no-debugger</pre>
<script type="application/json">{"text":"// eslint-disable no-debugger"}</script>`,
};
const control = "src/views/Witness.js";
const examples = {
  [control]: "import {db} from '../server/db.js'; db();",
  "src/views/Strict.js": "// eslint-disable-next-line no-debugger\ndebugger;",
};
const imports = [[all, control, 1, 1]];
const directives = [[strictRule, "src/views/Strict.js", 1, 1]];

for (const ext of Object.keys(scripts)) {
  const script = `src/views/Script.${ext}`;
  const open = `src/views/Open.${ext}`;
  const template = `src/views/Template.${ext}`;
  examples[script] = scripts[ext];
  examples[open] = scripts[ext].replace(/^\/\/ eslint-disable-next-line.*\n/m, "");
  examples[template] = templates[ext];
  examples[`src/views/Control.${ext}`] = templates[ext].replace(/^ *<!--.*\n/m, "");
  examples[`src/views/Decoy.${ext}`] = decoys[ext];
  const line = ext === "astro" ? 6 : 3;
  imports.push([all, script, line, 1], [all, open, line, 1]);
  directives.push(
    [strictRule, script, line + 1, 1],
    [strictRule, template, { vue: 3, svelte: 2, astro: 4 }[ext], ext === "vue" ? 3 : 1],
  );
}

const invoice = "src/views/Invoice.astro";
const doc = `---
import { db } from "@/server/db.js";
const heading = "🛍️ " + db();
---
<h1>{heading}</h1>
<script>
import { db } from "@/server/db.js";
console.log(db());
</script>
`.replaceAll("\n", "\r\n");

for (const host of ["eslint", "oxlint", "bun"]) {
  const testOptions = host === "bun" ? bunTests() : {};

  test(
    `${host} checks scripts, template comments and targeted imports at physical locations`,
    testOptions,
    () => {
      using app = fixture({ host }, examples);
      const issues = app.check(["src"]);
      assert.deepEqual(
        issues.filter(([rule]) => rule === strictRule),
        directives.toSorted(compareIssues),
      );
      assert.deepEqual(
        issues.filter(([rule]) => rule === all),
        imports.toSorted(compareIssues),
      );
      assert.deepEqual(app.check([db]), imports.toSorted(compareIssues));
      assert.deepEqual(
        app.check(["src/views/Script.vue"]).map(([rule]) => rule),
        [strictRule, ...(host === "oxlint" ? [] : ["no-debugger"]), all],
      );
      const { rules } = JSON.parse(
        success(app.cli("rules", "--file", "src/views/Script.vue", "--details")),
      );
      assert.equal(rules.find(({ name }) => name === strictRule)?.status, "enabled");

      if (host === "eslint") {
        for (const rule of [
          "vue/no-v-html",
          "svelte/no-at-html-tags",
          "astro/no-set-html-directive",
        ])
          assert(
            issues.some(([id, file]) => id === rule && file.includes("Control.")),
            rule,
          );
      }
    },
  );

  test(`${host} enforces strict without an indexed plugin`, testOptions, () => {
    using app = fixture({ host, plugin: false }, examples);

    assert.deepEqual(
      app.check(["src"]).filter(([rule]) => rule === strictRule),
      directives.toSorted(compareIssues),
    );
  });

  test(
    `${host} separates server and client imports of the same alias, overrides and suppressions`,
    testOptions,
    () => {
      const options = { host, rule: client };
      const server = "src/views/Server.astro";
      using app = fixture(options, {
        [invoice]: doc,
        [server]: doc.slice(0, doc.indexOf("<script>")),
      });
      const expected = [[client, invoice, 7, 1]];
      assert.deepEqual(app.check(["src"]), expected);
      assert.deepEqual(app.check([invoice]), expected);
      assert.deepEqual(app.check([db]), expected);
      assert.deepEqual(app.check([server], 0), []);

      const cfg = host === "eslint" ? "eslint.config.mjs" : ".oxlintrc.json";
      const override = {
        files: ["**/Invoice.astro", "**/Invoice.astro/*.ts"],
        rules: { [client]: "off" },
      };
      app.write(cfg, project({ ...options, overrides: [override] })[cfg]);
      assert.deepEqual(app.check([db], 0), []);
      app.write(cfg, project(options)[cfg]);

      app.write(
        invoice,
        doc.replace("<script>", `<script>\r\n// eslint-disable-next-line ${client}`),
      );
      assert.deepEqual(app.check([db]), [
        [strictRule, invoice, 7, 1],
        ...(host === "oxlint" ? [] : [[client, invoice, 8, 1]]),
      ]);
      app.write(
        invoice,
        doc.replace("<script>", "<script>\r\n// eslint-disable-next-line no-debugger"),
      );
      assert.deepEqual(app.check([db]), [[client, invoice, 8, 1]]);
      app.write(invoice, doc.replace("---", `---\r\n/* eslint-disable ${client} */`));
      assert.deepEqual(app.check([db]), [[client, invoice, 8, 1]]);
    },
  );
}

test("runLint uses the same component formats and importer selection as the CLI", () => {
  const report = runLint(oxlint(), {
    ...installed,
    formats,
    sources,
    files: { ...project({ host: "oxlint" }), ...examples },
    scope: [db],
  });

  assert.deepEqual(
    report.findings
      .map(({ rule, at }) => [rule, at.file, at.line, at.column])
      .toSorted(compareIssues),
    imports.toSorted(compareIssues),
  );
});

test("the published app, plugin and Astro config check the physical client import together", () => {
  const file = "src/server/db.ts";
  using app = fixture(
    { host: "eslint" },
    {
      "bretelles.config.ts": consumer.example("README.md", "bretelles/formats"),
      "eslint.config.mjs": consumer.example("LINTERS.md", "...astro.configs.base"),
      "lint/shop.ts": consumer.example("PLUGINS.md", "edge.region?.role"),
      [file]: "export const id=1;",
      [invoice]: `---\nimport "../server/db.ts";\n---\n<script>import "../server/db.ts";</script>`,
    },
  );
  assert.deepEqual(app.check([file]), [[client, invoice, 4, 9]]);
});

const expressions = {
  "src/views/Default.svelte": `{#if settings}{@const {loader=import("../server/db.js")} = settings}{loader}{/if}`,
  "src/views/Default.vue": `<template><button @click='() => { const {loader=import("../server/db.js")} = settings; load(loader) }'>Go</button></template>`,
  "src/views/Default.astro": `<p>{data.map(row => {const {loader=import("../server/db.js")} = row;return loader})}</p>`,
  "src/views/Columns.vue": `<template><p :[column.key]="import('../server/db.js')" @[handler.name]="track"></p></template>`,
  "src/views/Element.svelte": `<svelte:options customElement={{tag:"hello-world",extend:(base)=>{void import('../server/db.js');return base;}}} /><p>hello</p>`,
  "src/views/Value.vue": `<template><p :title="ok &amp;&amp; import('@/server/db.js')"></p></template>`,
  "src/views/Value.svelte": `<p>{import('@/server/db.js')}</p>`,
  "src/views/Value.astro": `<p>{import('@/server/db.js')}</p>`,
  "src/views/External.vue": `<script src="../server/db.js"></script>`,
  "src/views/External.astro": `<script src="../server/db.js"></script>`,
};

test("ESLint maps template imports and external scripts to their original document", () => {
  using app = fixture({ host: "eslint" }, expressions);
  const expected = Object.entries(expressions)
    .map(([file, text]) => [all, file, 1, text.search(/import\(|src=/) + 1])
    .toSorted(compareIssues);

  assert.deepEqual(app.check([db]), expected);
  assert.deepEqual(app.check(["src"]), expected);
});

function incomplete(result, pattern) {
  const output = result.stderr + result.stdout;
  assert.equal(result.status, 2, output);
  assert.match(output, pattern);
}

for (const host of ["oxlint", "bun"]) {
  const options = host === "bun" ? bunTests() : {};

  test(
    `${host} reports an uncovered template or src only for an active rule and a selected edge`,
    options,
    () => {
      const file = "src/views/Value.vue";
      const script = "src/views/External.astro";
      const other = "src/other.js";
      const config = { host, strict: false };
      using app = fixture(config, { [file]: expressions[file], [other]: "export {};" });
      incomplete(app.cli("check", db), /shop\/no-raw-db.*Value\.vue.*template/);
      assert.deepEqual(app.check([other], 0), []);

      const overrides = [{ files: ["**/*.vue"], rules: { [all]: "off" } }];
      app.write(".oxlintrc.json", project({ ...config, overrides })[".oxlintrc.json"]);
      assert.deepEqual(app.check([db], 0), []);

      using external = fixture(config, { [script]: expressions[script] });
      incomplete(external.cli("check", db), /shop\/no-raw-db.*External\.astro.*client/);
    },
  );

  test(`${host} refuses to assign identical fragments to arbitrary scripts`, options, () => {
    const fragment = `<script>import "@/server/db.js";</script>`;
    using app = fixture({ host }, { [invoice]: `${fragment}\n${fragment}` });
    incomplete(app.cli("check", db), /Cannot uniquely map.*Invoice\.astro/);
  });
}

test("ESLint does not silently skip an enabled physical rule when a processor omits a block", () => {
  const file = "src/views/Lost.vue";
  const config = {
    host: "eslint",
    strict: false,
    extra: `{files:["**/Lost.vue"],processor:{preprocess(){return []},postprocess(){return []}}}`,
  };
  using app = fixture(config, { [file]: scripts.vue });
  incomplete(app.cli("check", db), /shop\/no-raw-db.*Lost\.vue.*setup/);
  incomplete(app.cli("check", file), /shop\/no-raw-db.*Lost\.vue.*setup/);

  const cfg = "eslint.config.mjs";
  app.write(
    cfg,
    project({ ...config, overrides: [{ files: ["**/Lost.vue"], rules: { [all]: "off" } }] })[cfg],
  );
  assert.deepEqual(app.check([db], 0), []);
  app.write(cfg, project({ ...config, overrides: [{ ignores: [file] }] })[cfg]);
  assert.deepEqual(app.check([db], 0), []);
});

test("ESLint reports a missing client processor even when Astro frontmatter was visited", () => {
  const options = { host: "eslint", rule: client };
  const cfg = "eslint.config.mjs";
  const withoutProcessor = project(options)[cfg].replace(
    "...astro.configs.base,",
    `...astro.configs.base.map(({processor,...rest})=>rest),`,
  );
  using app = fixture(options, { [invoice]: doc, [cfg]: withoutProcessor });
  incomplete(app.cli("check", db), /shop\/no-client-db.*Invoice\.astro.*client script processor/);
});

for (const host of ["eslint", "bun"]) {
  const options = host === "bun" ? bunTests() : {};

  test(`${host} respects the virtual Astro config for identical scripts after src`, options, () => {
    const config = { host, flavor: "eslint", rule: client };
    const script = `<script>import "@/server/db.js";</script>`;
    const source = `<script src="./other.js"></script>\n${script}\n${script}`;
    const cfg = "eslint.config.mjs";
    using app = fixture(config, { [invoice]: source, "src/views/other.js": "export {};" });
    const reported = [
      [client, invoice, 2, 9],
      [client, invoice, 3, 9],
    ];
    assert.deepEqual(app.check([db]), reported);

    function disable(pattern) {
      const overrides = [{ files: [pattern], rules: { [client]: "off" } }];
      app.write(cfg, project({ ...config, overrides })[cfg]);
    }

    disable("**/Invoice.astro/3_*.ts");
    assert.deepEqual(app.check([db]), reported.slice(0, 1));
    disable("**/Invoice.astro/*.ts");
    assert.deepEqual(app.check([db], 0), []);
    disable("**/Invoice.astro");
    assert.deepEqual(app.check([db]), reported);
  });
}

for (const host of ["eslint", "oxlint", "bun"]) {
  const options = host === "bun" ? bunTests() : {};

  test(`${host} can use the project settings directly without the CLI snapshot`, options, () => {
    using app = fixture({ host, rule: client }, { [invoice]: doc });
    const args =
      host === "bun"
        ? ["--no-install", "lint", "--no-script"]
        : [
            join(
              consumer.cwd,
              "node_modules",
              host,
              host === "eslint" ? "bin/eslint.js" : "bin/oxlint",
            ),
          ];
    const result = spawnSync(
      host === "bun" ? "bun" : process.execPath,
      [...args, "--format=json", invoice],
      { cwd: app.root, encoding: "utf8", timeout: 60_000 },
    );

    if (result.error) throw result.error;

    assert.equal(result.status, 1, result.stderr + result.stdout);
    const output = JSON.parse(result.stdout);
    const issues = Array.isArray(output)
      ? output.flatMap((file) => file.messages)
      : output.diagnostics;
    assert.equal(issues.length, 1, result.stdout);
    assert.match(issues[0].ruleId ?? issues[0].code, /shop.*no-client-db/, result.stdout);
    assert.equal(issues[0].line ?? issues[0].labels[0].span.line, 7, result.stdout);
  });
}

test("a native script visitor sees aliases in dedented Astro fragments with define:vars", () => {
  const helper = `
  import {definePlugin,defineRules,onImport} from "bretelles/plugin";
  export default definePlugin({name:"shop",sources:{},rules:defineRules({
    "no-raw-db":{guideline:"Use a loader.",rule:onImport(({from,to})=>{
      if(from==="src/views/Invoice.astro" && to==="src/server/db.js")return "DB access.";
    })},
  })});`;
  const source = `---
const name="data";
---
<script define:vars={{name}}>
    import { db } from "@/server/db.js";
    console.log(name, db);
    import((
      "@/server/db.js" as const
    ));
</script>`.replaceAll("\n", "\r\n");
  using app = fixture({ host: "eslint" }, { "policy.mjs": helper, [invoice]: source });
  assert.deepEqual(app.check([db]), [
    [all, invoice, 5, 24],
    [all, invoice, 8, 7],
  ]);
});

// Exercise the same private reader boundary as the built-ins without adding a public format API.
test("a private document reader and an ESLint processor agree on physical widget locations", () => {
  const cart = "src/views/Cart.widget";
  const clean = "src/views/Clean.widget";
  using app = fixture(
    { host: "eslint", preload: "widget.mjs" },
    {
      "widget.mjs": `
      const {readers}=await import(new URL("./formats/readers.js",import.meta.resolve("bretelles")));
      readers.widget=({text,script})=>{
        if(!text.startsWith("@component ") || !text.includes("\\n"))throw Error("Invalid widget");
        script({region:{format:"widget",role:"script"},lang:"js",start:text.indexOf("\\n")+1,end:text.length});
      };`,
      "bretelles.config.ts": `
      import {defineBretelles} from "bretelles";
      import {eslint} from "bretelles/eslint";
      export default defineBretelles({formats:[{name:"widget"}],sources:{include:["src/**"]},linters:[eslint()]});`,
      "eslint.config.mjs": `
      import shop from "./policy.mjs";
      const widget={
        meta:{name:"acme-widget",version:"0.1.0"},
        preprocess(text){return [text.slice(text.indexOf("\\n")+1)]},
        postprocess([messages]){
          return messages.map(m=>({...m,line:m.line+1,endLine:m.endLine?m.endLine+1:undefined}));
        }
      };
      export default [
        {files:["**/*.widget"],processor:widget},
        {files:["**/*.{widget,js}"],plugins:{shop},rules:{"shop/no-raw-db":"error"}}
      ];`,
      [cart]: `@component Cart
import { db } from '../server/db.js';
// eslint-disable-next-line no-console
console.log(db());
`,
      [clean]: `@component Clean
const label = "// eslint-disable no-console";
`,
    },
  );

  assert.deepEqual(app.check(["src"]), [
    [strictRule, cart, 3, 1],
    [all, cart, 2, 1],
  ]);
  assert.deepEqual(app.check([db]), [[all, cart, 2, 1]]);
  assert.deepEqual(app.check([clean], 0), []);
});

test("strict checks reject dropped, moved or duplicated processor diagnostics", () => {
  const file = "src/views/Order.vue";
  const config = { host: "eslint" };
  const cfg = "eslint.config.mjs";
  const extra = (output) => `{
    files:["${file}"],
    processor:{preprocess(text){return [text]},postprocess([issues]){return ${output}}}
  }`;
  const text = `<script setup>import "@/server/db.js";</script>`;
  using app = fixture(config, { [file]: text });

  for (const [output, scope, pattern] of [
    ["[]", db, /dropped or changed.*shop\/no-raw-db.*Order\.vue:1:15/],
    ["issues.map(m=>({...m,column:1}))", file, /dropped or changed.*Order\.vue/],
    ["issues.concat(issues)", db, /duplicated.*Order\.vue/],
  ]) {
    app.write(cfg, project({ ...config, extra: extra(output) })[cfg]);
    incomplete(app.cli("check", scope), pattern);
  }

  app.write(cfg, project({ ...config, extra: extra("[]") })[cfg]);
  app.write(file, `<!-- eslint-disable no-debugger -->\n${text}`);
  incomplete(app.cli("check", db), /dropped or changed.*Order\.vue/);

  app.write("bretelles.config.ts", project({ ...config, strict: false })["bretelles.config.ts"]);
  assert.deepEqual(app.check([db], 0), []);
});

test("strict attributes a processor's suppressed template import to its HTML directive", () => {
  const file = "src/views/Order.vue";
  const text = `<template>
<!-- eslint-disable-next-line shop/no-raw-db -->
<p>{{ import('@/server/db.js') }}</p>
</template>`;
  using app = fixture({ host: "eslint" }, { [file]: text });
  assert.deepEqual(app.check([db]), [[strictRule, file, 2, 1]]);
  app.write(file, text.replace("shop/no-raw-db", "no-debugger"));
  assert.deepEqual(app.check([db]), [[all, file, 3, 7]]);
});

test("native path overrides can turn off component checks without relying on inline configuration", () => {
  const file = "src/views/Order.vue";
  const text = `<script>
/* eslint shop/no-raw-db: "off" */
import "@/server/db.js";
</script>`;
  const config = { host: "eslint", strict: false };
  using app = fixture(config, { [file]: text });
  incomplete(app.cli("check", db), /Cannot verify.*shop\/no-raw-db.*Order\.vue/);
  const overrides = [{ files: [file], rules: { [all]: "off" } }];
  app.write("eslint.config.mjs", project({ ...config, overrides })["eslint.config.mjs"]);
  assert.deepEqual(app.check([db], 0), []);
});

test("a split targeted check visits a Vue importer through ESLint when Oxlint owns the target", () => {
  const file = "src/views/Value.vue";
  const config = { host: "eslint" };
  const selection = `
    import {defineBretelles} from "bretelles";
    import {vue} from "bretelles/formats";
    import {eslint} from "bretelles/eslint";
    import {oxlint} from "bretelles/oxlint";
    export default defineBretelles({
      formats:[vue()],
      sources:{include:["src/**"]},
      linters:[eslint({}, {files:["**/*.vue"]}),oxlint({}, {files:["**/*.js"]})]
    });`;
  using app = fixture(config, {
    [file]: expressions[file],
    ".oxlintrc.json": JSON.stringify({
      categories: { correctness: "off" },
      rules: { "no-debugger": "error" },
      ignorePatterns: ["**/*.vue"],
    }),
    "bretelles.config.ts": selection,
  });

  assert.deepEqual(app.check([db]), [[all, file, 1, expressions[file].indexOf("import(") + 1]]);
  const trace = JSON.parse(success(app.cli("--trace-imports", file)));
  assert.deepEqual(
    trace.dependencies.map(({ file: from, target, region }) => [from, target, region]),
    [[file, db, { format: "vue", role: "template" }]],
  );
  const discovery = JSON.parse(success(app.cli("discover", file)));
  assert.ok(
    discovery.rules.some(({ name, status }) => name === strictRule && status === "enabled"),
  );
});

test("a persistent ESLint editor uses the current Astro buffer for the index and script positions", () => {
  using app = fixture(
    { host: "eslint" },
    {
      [invoice]: "<h1>Saved</h1>",
      "editor.mjs": `
      import assert from "node:assert/strict";
      import {resolve} from "node:path";
      import {ESLint} from "eslint";
      import plugin from "eslint-plugin-astro";
      import {readProject} from "bretelles";
      import {astro} from "bretelles/formats";
      import {definePlugin, defineRules, noImports} from "bretelles/plugin";
      const file="${invoice}";
      const edits={};
      const shop=definePlugin({
        name:"shop",project:root=>readProject({root,formats:[astro()],include:["src/**"],edits}),
        rules:defineRules({"no-client-db":{guideline:"Use the loader.",rule:noImports(
          ({edge,importsRuntime})=>edge.region?.role==="client" && importsRuntime("${db}")
        )}}),
      });
      const lint=new ESLint({overrideConfigFile:true,overrideConfig:[
        ...plugin.configs.base,
        {files:["**/*.{astro,ts}"],plugins:{shop},rules:{"${client}":"error"}},
      ]});
      async function buffer(text){
        edits[file]=text;
        shop.reset();
        const [result]=await lint.lintText(text,{filePath:resolve(file)});
        return result.messages.map(m=>[m.ruleId,m.line,m.column]);
      }
      const text=${JSON.stringify(doc)};
      assert.deepEqual(await buffer(text),[["${client}",7,1]]);
      assert.deepEqual(await buffer(text.slice(0,text.indexOf("<script>"))),[]);
      assert.deepEqual(await buffer(text.replace("<script>","\\n<script>")),[["${client}",8,1]]);
    `,
    },
  );
  success(
    spawnSync(process.execPath, ["editor.mjs"], {
      cwd: app.root,
      encoding: "utf8",
      timeout: 60_000,
    }),
  );
});

test("an installed rule package can own a separate SDK without losing component visits", () => {
  const dependency = "@acme/component-policy";
  const dir = `node_modules/${dependency}`;
  consumer.write(
    `${dir}/package.json`,
    JSON.stringify({ name: dependency, type: "module", exports: "./index.mjs" }),
  );
  consumer.write(
    `${dir}/index.mjs`,
    `
    import {defineRules,noImports} from "bretelles/plugin";
    export const sdk=import.meta.resolve("bretelles");
    export const rules=defineRules({
      "no-raw-db":{guideline:"Use the loader.",rule:noImports({from:"src/views/**",to:"src/server/**"})},
    });`,
  );
  cpSync(
    join(consumer.cwd, "node_modules/bretelles"),
    join(consumer.cwd, dir, "node_modules/bretelles"),
    { recursive: true },
  );
  const file = "src/views/View.vue";
  const script = `<script>import "../server/db.js";</script>`;
  using app = fixture(
    { host: "eslint", dependencies: [dependency] },
    {
      "policy.mjs": `
      import {definePlugin} from "bretelles/plugin";
      import {rules,sdk} from "${dependency}";
      if(sdk===import.meta.resolve("bretelles"))throw new Error("Expected separate SDK installs.");
      export default definePlugin({name:"shop",sources:{},rules});`,
      [file]: script,
      [invoice]: script,
    },
  );

  assert.deepEqual(app.check([db]), [
    [all, invoice, 1, 9],
    [all, file, 1, 9],
  ]);
  assert.deepEqual(app.check([invoice]), [[all, invoice, 1, 9]]);
});

test("Vue and Svelte HTML directives can suppress the immediately following script", () => {
  const files = ["src/views/Order.svelte", "src/views/Order.vue"];
  const script = `<script>import "../server/db.js";</script>`;
  const directive = "<!-- eslint-disable-next-line shop/no-raw-db -->";
  using app = fixture(
    { host: "eslint" },
    Object.fromEntries(files.map((file) => [file, `${directive}\n${script}`])),
  );
  const expected = files.map((file) => [strictRule, file, 1, 1]);
  assert.deepEqual(app.check(files), expected);
  assert.deepEqual(app.check([db]), expected);
  const discovery = app.cli("discover", ...files);
  assert.equal(discovery.status, 0, discovery.stderr);

  for (const file of files) app.write(file, `${directive}\n<template>Hello</template>\n${script}`);

  assert.deepEqual(
    app.check([db]),
    files.map((file) => [all, file, 3, 9]),
  );
});

test("Astro tracks imports in client script attributes and static expression sources", () => {
  const vars = `<script define:vars={{x: import("../server/db.js")}}>console.log(x)</script>`;
  const src = `<script src={("../server/db.js")}></script>`;
  const click = `<button onclick={() => import(("../server/db.js"))}>Go</button>`;
  using app = fixture({ host: "eslint" }, { [invoice]: `${vars}\n${src}\n${click}` });
  const expected = [
    [all, invoice, 1, vars.indexOf("import(") + 1],
    [all, invoice, 2, 9],
    [all, invoice, 3, click.indexOf("import(") + 1],
  ];
  assert.deepEqual(app.check([db]), expected);
  assert.deepEqual(app.check([invoice]), expected);
  const trace = JSON.parse(success(app.cli("--trace-imports", invoice)));
  assert.deepEqual(
    trace.dependencies.map((edge) => [edge.region.role, edge.specifierAt.column]),
    [
      ["template", vars.indexOf('"') + 1],
      ["client", src.indexOf('"') + 1],
      ["template", click.indexOf('"') + 1],
    ],
  );
});

test("ESLint retains first-line columns with a BOM and resolves whitespace before frontmatter", () => {
  const file = "src/views/App.vue";
  const other = "src/views/App.svelte";
  const bytes = `\uFEFF<script>import "../server/db.js";</script>`;
  const page = `\uFEFF\n---\nimport "../server/db.js";\n---\n<h1>Invoice</h1>`;
  using app = fixture({ host: "eslint" }, { [file]: bytes, [other]: bytes, [invoice]: page });

  assert.deepEqual(app.check([db]), [
    [all, other, 1, 9],
    [all, file, 1, 9],
    [all, invoice, 3, 1],
  ]);
});

for (const host of ["eslint", "bun"]) {
  const options = host === "bun" ? bunTests() : {};

  test(`${host} verifies the configured severity of processor warnings`, options, () => {
    const file = "src/views/Order.vue";
    const config = {
      host,
      flavor: "eslint",
      extra: `{files:["**/*.vue"],processor:{
        preprocess(text){return [text]},
        postprocess([issues]){return issues.map(m=>({...m,severity:1}))}
      }}`,
    };
    using app = fixture(config, { [file]: '<script setup>import "@/server/db.js";</script>' });
    incomplete(app.cli("check", db), /severity.*shop\/no-raw-db.*Order\.vue:1:15/);

    const name = "eslint.config.mjs";
    // The client override must win over the physical Astro file's error level.
    const overrides = [{ files: [file, "**/*.astro/*.ts"], rules: { [all]: "warn" } }];
    app.write(invoice, '\uFEFF<script>import "@/server/db.js";</script>');
    app.write(name, project({ ...config, overrides })[name]);
    const result = JSON.parse(success(app.cli("check", db)));
    assert.deepEqual(
      result.warnings.map(({ rule, at }) => [rule, at.file, at.column]).toSorted(compareIssues),
      [
        [all, invoice, 9],
        [all, file, 15],
      ],
    );
  });

  test(`${host} accounts for a BOM only in the official Astro client processor`, options, () => {
    const config = {
      host,
      flavor: "eslint",
      rule: client,
      overrides: [{ files: ["**/*.astro"], rules: { [client]: "off" } }],
      extra: `{files:["**/*.md"], processor:{preprocess(text){return [text]}, postprocess(lists){return lists.flat()}}},
        {files:["**/*.md"], processor:{...astro.processors["client-side-ts"],meta:{name:"astro/client-side-ts"}}}`,
    };
    const script = `<script>import "@/server/db.js";</script>`;
    const text = `\uFEFF${script}${script}\r\n${script}`;
    using app = fixture(config, { [invoice]: text });
    const expected = [
      [client, invoice, 1, 9],
      [client, invoice, 1, script.length + 9],
      [client, invoice, 2, 9],
    ].toSorted(compareIssues);

    assert.deepEqual(app.check([db]), expected);
    const file = "eslint.config.mjs";
    function processor(value) {
      const extra = `{files:["**/*.astro"],processor:${value}}`;
      app.write(file, project({ ...config, extra })[file]);
    }

    const extra = `{files:["**/*.astro"],processor:astro.processors["client-side-ts"]},
      {files:["**/other/*.astro"],processor:{...astro.processors["client-side-ts"]}}`;
    app.write(file, project({ ...config, extra })[file]);
    assert.deepEqual(app.check([invoice]), expected);

    // A custom wrapper can print the same name as the framework's processor.
    processor('{...astro.processors["client-side-ts"],meta:{name:"astro/client-side-ts"}}');
    incomplete(app.cli("check", db), /dropped or changed.*Invoice\.astro:1:9/);
  });

  test(
    `${host} verifies the client visit when a plugin extends Astro with its own processor`,
    options,
    () => {
      const config = { host, flavor: "eslint", rule: client };
      const page = `<script>import "@/server/db.js";</script>`;
      const file = "eslint.config.mjs";
      using app = fixture(config, { [invoice]: page });

      for (const key of ["custom", "client-side-ts"]) {
        const extra = `{
        files:["**/*.astro"],
        plugins:{wrapper:{...astro, processors:{
          ...astro.processors, "${key}":{preprocess(text){return [text]}, postprocess(lists){return lists.flat()}}
        }}},
        processor:"wrapper/${key}"
      }`;
        app.write(file, project({ ...config, extra })[file]);
        incomplete(app.cli("check", db), /Cannot verify.*no-client-db.*Invoice\.astro/);
      }

      // Some plugins publish their own base preset with the same keys as Astro.
      const wrapper = `
        const wrapper = {...astro,processors:{...astro.processors,"client-side-ts":{
          preprocess(text){return [text]},postprocess(lists){return lists.flat()}
        }}};
        wrapper.configs = {...astro.configs,base:astro.configs.base.map(section =>
          section.plugins?.astro ? {...section,plugins:{...section.plugins,astro:wrapper}} : section
        )};
      `;
      const original = project(config)[file];
      app.write(
        file,
        original
          .replace("export default [", `${wrapper}\nexport default [`)
          .replace("...astro.configs.base,", "...wrapper.configs.base,"),
      );
      incomplete(app.cli("check", db), /Cannot verify.*no-client-db.*Invoice\.astro/);
    },
  );
}

test("a check targeting a pathsOnly component also checks imports from ordinary modules", () => {
  const secret = "src/server/Secret.vue";
  const caller = "src/views/View.js";
  using app = fixture(
    { host: "eslint", sourceOptions: { ...sources, pathsOnly: ["src/server/**"] } },
    {
      [caller]: 'import "../server/Secret.vue";',
      [secret]: "<script>export default {};</script>",
    },
  );
  assert.deepEqual(app.check([secret]), [[all, caller, 1, 1]]);
});

test("a component declaring a private require cannot hide another component's dependency", () => {
  const file = "src/views/WithDB.vue";
  using app = fixture(
    { host: "eslint" },
    {
      [file]: '<script setup lang="ts">require("../server/db.js");</script>',
      "src/views/Other.vue":
        '<script setup lang="ts">function require(v:string){return v;} require("../server/db.js");</script>',
    },
  );
  assert.deepEqual(app.check([db]), [[all, file, 1, 25]]);
});

test("a fatal virtual parser error stays visible when only the Astro client's target is checked", () => {
  const config = {
    host: "eslint",
    dependencies: ["espree"],
    overrides: [{ files: ["**/*.astro"], rules: { [all]: "off" } }],
    extra: '{files:["**/*.astro/*.ts"],languageOptions:{parser:(await import("espree"))}}',
  };
  using app = fixture(config, {
    [invoice]: '<script>import "../server/db.js";const x: number=1;</script>',
    "src/other.js": "export {};",
  });
  incomplete(app.cli("check", db), /Invoice\.astro.*Parsing error/);
  assert.deepEqual(app.check(["src/other.js"], 0), []);
  app.write(invoice, '<script>import "../server/db.js";</script>');
  assert.deepEqual(app.check([db]), [[all, invoice, 1, 9]]);
  app.write("bretelles.config.ts", project({ ...config, strict: false })["bretelles.config.ts"]);
  app.write(
    invoice,
    '<script>/* eslint shop/no-raw-db: "off" */ import "../server/db.js";</script>',
  );
  assert.deepEqual(app.check([db], 0), []);
});

for (const host of ["eslint", "oxlint", "bun"]) {
  const options = host === "bun" ? bunTests() : {};
  test(
    `${host} emits file and project anchors once, including after an empty script`,
    options,
    () => {
      const docs = {
        "src/views/Order.vue": '<script></script>\n<script setup>const msg="hello";</script>',
        "src/views/Text.svelte":
          '<script module>const base="hello";</script>\n<script>const msg=base;</script>',
        [invoice]: '<script>const msg="hello";</script>',
      };
      const local = "shop/file";
      const global = "shop/project";
      const plugin = `
      import {definePlugin, defineRules, onFile,onProject} from "bretelles/plugin";
      export default definePlugin({name:"shop",sources:{},rules:defineRules({
        file:{guideline:"Check names.",rule:onFile(()=>"File problem.")},
        project:{guideline:"Check ownership.",rule:onProject(({project})=>[...project.selected].map(file=>({
          at:{file,line:1,column:1},message:"Project problem.",
        })))},
      })});`;
      using app = fixture(
        {
          host,
          rule: local,
          overrides: [{ files: ["**/*.{astro,svelte,vue}"], rules: { [global]: "error" } }],
        },
        {
          ...docs,
          "policy.mjs": plugin,
        },
      );
      const files = Object.keys(docs);
      const expected = files
        .flatMap((file) => [
          [local, file, 1, 1],
          [global, file, 1, 1],
        ])
        .toSorted(compareIssues);
      assert.deepEqual(app.check(files), expected);
    },
  );
}

for (const host of ["oxlint", "bun"]) {
  const options = host === "bun" ? bunTests() : {};
  test(
    `${host} restores physical import positions after a BOM, CR and a Unicode line separator`,
    options,
    () => {
      const file = "src/views/View.vue";
      const statement = 'import "../server/db.js";';
      const text = `\uFEFF<script setup>${statement}\r    ${statement}\u2028  ${statement}\n</script>`;
      using app = fixture({ host }, { [file]: text });
      const expected = [
        [all, file, 1, 15],
        [all, file, 2, 5],
        [all, file, 3, 3],
      ];
      assert.deepEqual(app.check([file]), expected);
      assert.deepEqual(app.check([db]), expected);
      const { issues } = JSON.parse(app.cli("check").stdout);

      assert.equal(issues.length, expected.length);

      for (const item of issues) assert.doesNotMatch(item.message, /[a-f0-9]{8}-[a-f0-9]{4}-/);
    },
  );
}

test("Astro virtual registrations own their guideline, review status and discovery scope", () => {
  const flags = `eslint({}, {denyWarnings:true,reviewWarnings:["${all}"]})`;
  const config = {
    host: "eslint",
    plugin: false,
    extra: `
      {files:["**/*.astro/*.ts"],plugins:{shop},rules:{"${all}":"warn"}},
      {files:["**/*.astro"],plugins:{shop:(await import("./server.mjs")).default},rules:{"${all}":"error"}},
    `,
  };
  using app = fixture(config, {
    "bretelles.config.ts": project(config)["bretelles.config.ts"].replace("eslint()", flags),
    "server.mjs": policy.replace("Use the loader.", "Use a service."),
    [invoice]: '<script>import "../server/db.js";</script>',
  });
  const result = JSON.parse(success(app.cli("check", db)));
  assert.deepEqual(
    result.reviews.map(({ at, guideline }) => [at.file, guideline]),
    [[invoice, "Use the loader."]],
  );
  assert.deepEqual(result.warnings, []);
  function choices(file) {
    const data = JSON.parse(success(app.cli("discover", file)));
    return data.rules
      .filter(({ name }) => name === `eslint/${all}`)
      .map(({ guideline, severity }) => [guideline, severity])
      .toSorted(compareIssues);
  }
  const both = [
    ["Use a service.", "error"],
    ["Use the loader.", "warning"],
  ];
  assert.deepEqual(choices(db), both);
  app.write(invoice, "<script>const ok=true;</script>");
  assert.deepEqual(choices(invoice), both);
  assert.deepEqual(choices(db), []);
  app.write(
    invoice,
    '---\nimport "../server/db.js";\n---\n<script>import "../server/db.js";</script>',
  );
  const mixed = app.cli("check", db);
  assert.equal(mixed.status, 1, mixed.stderr + mixed.stdout);
  const { issues, reviews } = JSON.parse(mixed.stdout);
  assert.deepEqual(
    issues.map(({ at, guideline }) => [at.line, guideline]),
    [[2, "Use a service."]],
  );
  assert.deepEqual(
    reviews.map(({ at, guideline }) => [at.line, guideline]),
    [[4, "Use the loader."]],
  );
});

test("a syntax-only virtual Astro helper keeps guidance without requesting a TypeScript index", () => {
  const config = {
    host: "eslint",
    plugin: false,
    strict: false,
    extra: `{files:["**/*.astro/*.ts"],plugins:{shop},rules:{"${all}":"warn"}}`,
  };
  using app = fixture(config, {
    "policy.mjs": `
      import {definePlugin,defineRules} from "bretelles/plugin";
      export default definePlugin({name:"shop",rules:defineRules({
        "no-raw-db":{guideline:"Use the loader.",rule:context=>({
          ImportDeclaration(node){context.report({node,message:"Client import."})}
        })},
      })});`,
    "bretelles.config.ts": project(config)["bretelles.config.ts"].replace(
      "eslint()",
      `eslint({}, {denyWarnings:true,reviewWarnings:["${all}"]})`,
    ),
    "tsconfig.json": "{ invalid }",
    [invoice]: '<script>import "../server/db.js";</script>',
  });
  const result = JSON.parse(success(app.cli("check", invoice)));
  assert.deepEqual(
    result.reviews.map(({ at, guideline }) => [at.file, guideline]),
    [[invoice, "Use the loader."]],
  );
  assert.equal(result.index, null);
});

test("a complete frozen ESLint rule keeps its receiver, options, fixes and Astro guideline", () => {
  const config = {
    host: "eslint",
    plugin: false,
    extra: `{files:["**/*.astro/*.ts"],plugins:{shop},rules:{"${all}":["warn","clients"]}}`,
  };
  using app = fixture(config, {
    "policy.mjs": `
      import {definePlugin,defineRules} from "bretelles/plugin";
      class Native{
        #meta={type:"problem",fixable:"code",schema:[{enum:["clients"]}],messages:{found:"No imports in {{place}}."}};
        get meta(){return this.#meta}
        create(context){
          if(this!==native)throw new Error("Incorrect receiver.");
          return {ImportDeclaration(node){context.report({node,messageId:"found",data:{place:context.options[0]},fix:fixer=>fixer.remove(node)})}}
        }
      }
      const native=Object.freeze(new Native());
      const plugin=definePlugin({name:"shop",rules:defineRules({
        "no-raw-db":{guideline:"Use the loader.",rule:native},
      })});
      export default plugin;`,
    "bretelles.config.ts": project(config)["bretelles.config.ts"].replace(
      "eslint()",
      `eslint({}, {denyWarnings:true,reviewWarnings:["${all}"]})`,
    ),
    [invoice]: '<script>import "../server/db.js";</script>',
  });
  const result = JSON.parse(success(app.cli("check", invoice)));
  const [review] = result.reviews;
  assert.equal(review.guideline, "Use the loader.");
  assert.equal(review.message, "No imports in clients.");
  assert.deepEqual(review.original.fix, { range: [8, 33], text: "" });
  app.write(invoice, "<script>const ok=true;</script>");
  const data = JSON.parse(success(app.cli("discover", invoice)));
  assert.equal(
    data.rules.find(({ name }) => name === `eslint/${all}`)?.guideline,
    "Use the loader.",
  );
});

test("Astro static script types preserve both indexed imports and strict comments", () => {
  const source = `<script type="MODULE">import "../server/db.js";</script>
<script type={"module"}>
// eslint-disable-next-line shop/no-raw-db
import "../server/db.js";
</script>`;
  using app = fixture({ host: "eslint" }, { [invoice]: source });
  assert.deepEqual(app.check([db]), [
    [strictRule, invoice, 3, 1],
    [all, invoice, 1, source.indexOf("import") + 1],
    [all, invoice, 4, 1],
  ]);
});

function vueRender(markup, inline) {
  return compileVue(markup, {
    mode: "module",
    inline,
    bindingMetadata: { service: BindingTypes.SETUP_CONST },
  }).code;
}

test("Vue checks the outer v-else-if and distinguishes local expressions from namespaced tags", () => {
  const file = "View.vue";
  const header = '<script setup>import * as service from "./db.js";</script>';
  const condition =
    '<p v-if="ok"/><p v-else-if="service.db()" v-for="service in rows">{{service.local()}}</p>';
  using app = createFixture({ files: { "db.js": "export const db=3;" } });
  const scan = () => readProject({ root: app.root, formats: [vue()] });
  const write = (markup, script = header) =>
    writeFileSync(join(app.root, file), `${script}<template>${markup}</template>`);
  const members = () =>
    scan()
      .imports({ from: file, target: "db.js" })[0]
      .selections.map((s) => s.name);

  assert.match(vueRender(condition, false), /\$setup\.service\.db\(\)/);
  write(condition);
  assert.deepEqual(members(), ["db"]);
  write("<service.Db/>");
  assert.deepEqual(members(), ["Db"]);

  for (const markup of [
    '<div v-for="service in rows"><service.Db/>{{service.local()}}</div>',
    '<Child v-slot="{service}"><service.Db/>{{service.local()}}</Child>',
  ]) {
    assert.match(vueRender(markup, false), /\$setup\["service"\]\.Db/);
    assert.match(vueRender(markup, true), /\(service\.Db\)/);
    write(markup);
    assert.throws(scan, /View\.vue.*service.*Rename/);
    write(markup.replace("<service.Db/>", ""));
    assert.deepEqual(members(), []);
    write(markup, header.replace("import * as service", "import * as library"));
    assert.deepEqual(members(), []);
  }
});

test("Vue resolves namespaced tags by their visible setup binding and skips v-pre", () => {
  const file = "View.vue";
  const primary = 'import * as UserService from "./db.js";';
  const secondary = 'import * as userService from "./mock.js";';
  const markup = '<Child v-slot="{UserService}"><user-service.Db/></Child>';
  using app = createFixture({
    files: { "db.js": "export const Db=1", "mock.js": "export const Db=2" },
  });
  const scan = (view, script = primary) => {
    writeFileSync(
      join(app.root, file),
      `<script setup lang="ts">${script}</script><template>${view}</template>`,
    );
    return readProject({ root: app.root, formats: [vue()] })
      .imports({ from: file })
      .flatMap((edge) => edge.selections.map((s) => [edge.specifier, s.name]));
  };
  const bindingMetadata = { UserService: BindingTypes.SETUP_CONST };
  const render = compileVue(markup, { mode: "module", bindingMetadata }).code;
  assert.match(render, /\$setup\["UserService"\]\.Db/);
  assert.deepEqual(scan("<user-service.Db/>"), [["./db.js", "Db"]]);
  assert.throws(() => scan(markup), /View\.vue.*user-service\.Db.*Rename/);
  assert.deepEqual(scan(markup, primary + secondary), [["./mock.js", "Db"]]);
  assert.deepEqual(scan("<user-service.Db/>", `${primary}type userService = string;`), [
    ["./db.js", "Db"],
  ]);
  assert.throws(
    () => scan("<user-service.Db/>", `${primary}const userService = {};`),
    /View\.vue.*user-service\.Db.*Rename/,
  );
  assert.deepEqual(scan('<div v-for="UserService in rows"><UserService.Db v-pre/></div>'), []);
  assert.deepEqual(scan("<div v-pre><UserService.Db/></div>"), []);
});

test("Svelte slot references agree with the client and server code generated by the compiler", () => {
  const header =
    '<script>import * as service from "./db.js"; import Child from "./Child.svelte";</script>';
  const cases = {
    Mixed: [
      '<Child let:service><p>{service.other()}</p><div slot="item">{service.db()}</div></Child>',
      ["db"],
    ],
    Named: [
      '<Child><svelte:fragment slot="item" let:service>{service.db()}</svelte:fragment></Child>',
      [],
    ],
    Element: [
      '<Child><div slot="item" let:service title={service.attr()}>{service.db()}</div></Child>',
      [],
    ],
    Alias: ['<Child><p let:row={service} slot="row">{service.db()}</p></Child>', []],
    Object: ["<Child let:row={{key: service}}>{service.db()}</Child>", []],
    Array: ["<Child let:row={[service]}>{service.db()}</Child>", []],
    Shorthand: ["<Child let:row={{service}}>{service.db()}</Child>", []],
    Prop: ["<Child let:service title={service.attr()}>{service.db()}</Child>", ["attr"]],
    Sibling: [
      '<Child let:service><div slot="item" let:x={obj} title={service.attr()}>{obj.db()}</div></Child>',
      ["attr"],
    ],
    Nested: [
      '<Child let:service><Child slot="item" let:x={row} title={service.attr()}>{row.db()}</Child></Child>',
      ["attr"],
    ],
    Default: ["<Child let:service>{service.db()}</Child>", []],
    Explicit: ['<Child><div slot="default" let:service>{service.db()}</div></Child>', []],
    Fragment: [
      "<Child><svelte:fragment let:service>{service.db()}</svelte:fragment><p>{service.other()}</p></Child>",
      [],
    ],
    SnippetProps: ["<Child value={service.db()}>{#snippet service()}hello{/snippet}</Child>", []],
    Inner: ['<Child let:service><Child><div slot="inner">{service.db()}</div></Child></Child>', []],
    Snippet: ["<Child let:service>{#snippet row()}{service.db()}{/snippet}</Child>", ["db"]],
    SnippetParam: [
      "<Child let:service>{#snippet row(service)}{service.db()}{/snippet}</Child>",
      [],
    ],
    ChildSnippet: [
      "<Child let:service><p>{#snippet row()}{service.db()}{/snippet}</p></Child>",
      [],
    ],
    ObjectRest: ["<Child let:row={{...service}}>{service.db()}</Child>", []],
    Const: [
      '<Child>{@const service = obj}<p>{service.other()}</p><div slot="item">{service.db()}</div></Child>',
      ["db"],
    ],
  };
  const files = { "db.js": "export const db=3;export const attr=4;", "Child.svelte": "<slot />" };

  for (const [name, [markup]] of Object.entries(cases)) {
    const filename = `${name}.svelte`;
    const source = header + markup;
    files[filename] = source;

    for (const generate of ["client", "server"])
      files[`${name}.${generate}.js`] = compile(source, { generate, filename }).js.code;
  }

  using app = createFixture({ files });
  const graph = readProject({ root: app.root, formats: [svelte()] });
  const members = (from) =>
    graph
      .imports({ from, target: "db.js" })
      .flatMap((edge) => edge.selections.map((selection) => selection.name));

  for (const [name, [, expected]] of Object.entries(cases)) {
    for (const generate of ["client", "server"])
      assert.deepEqual(
        members(`${name}.${generate}.js`),
        expected,
        `Generated ${name}.${generate}.js`,
      );

    assert.deepEqual(members(`${name}.svelte`), expected, `Original ${name}.svelte`);
  }
});

test("Svelte detects conflicting client and server bindings only for an imported namespace read", () => {
  const file = "View.svelte";
  const header =
    '<script>import * as service from "./db.js"; import Child from "./Child.svelte";</script>';
  const files = { "db.js": "export const db=3;", "Child.svelte": "<slot />" };
  using app = createFixture({ files });
  const scan = () => readProject({ root: app.root, formats: [svelte()] });
  const write = (name, value) => writeFileSync(join(app.root, name), value);

  for (const [slot, reader] of [
    ["<Child let:row={{item: service = {}}}>_</Child>", "client"],
    ["<Child let:row={[service = {}]}>_</Child>", "client"],
    ["<Child let:row={[...service]}>_</Child>", "client"],
    ['<Child let:service><div slot="default">_</div></Child>', "server"],
    ['<Child let:service><svelte:fragment slot="default">_</svelte:fragment></Child>', "server"],
    ["<Child><div let:service>_</div></Child>", "server"],
    ["<Child><div let:service title=_/></Child>", "server"],
    ["<Child><div let:service></div><p>_</p></Child>", "server"],
  ]) {
    const use = (markup) => header + slot.replace("_", markup);
    const source = use("{service.db()}");

    for (const generate of ["client", "server"])
      write(`${generate}.js`, compile(source, { generate, filename: file }).js.code);

    const generated = scan();
    const reads = (from) =>
      generated
        .imports({ from, target: "db.js" })
        .flatMap((edge) => edge.selections.map((s) => s.name));
    assert.deepEqual(reads(`${reader}.js`), ["db"], slot);
    assert.deepEqual(reads(reader === "client" ? "server.js" : "client.js"), [], slot);
    write(file, source);
    assert.throws(scan, /View\.svelte.*service.*Rename/);
    write(file, use("{items.map(service=>service.db())}"));
    assert.deepEqual(scan().imports({ from: file, target: "db.js" })[0].selections, []);
    write(file, source.replace("import * as service", "import * as library"));
    assert.deepEqual(scan().imports({ from: file, target: "db.js" })[0].selections, []);
  }
});

test("member policies protect template and second-script reads when checking either endpoint", () => {
  const header = 'import * as service from "../server/db.js";';
  const views = {
    "src/views/Use.vue": `<script setup>${header}</script><template><button @click="service.db()">Load</button></template>`,
    "src/views/Use.svelte": `<script>${header}</script><button onclick={() => service.db()}>Load</button>`,
    "src/views/Action.svelte": `<script>${header}</script><button use:service.db>Load</button>`,
    "src/views/Mixed.svelte": `<script>${header}</script><Child let:service><p>{service.other()}</p><div slot="item">{service.db()}</div></Child>`,
    "src/views/Use.astro": `---\n${header}\n---\n<p>{service.db()}</p>`,
    "src/views/Both.vue": `<script>${header}</script><script setup>service.db();</script><template><p>Hello</p></template>`,
    "src/views/Both.svelte": `<script module>${header}</script><script>service.db();</script><p>Hello</p>`,
  };
  using app = fixture(
    { host: "eslint" },
    {
      "policy.mjs": policy.replace(
        'to: "src/server/**"',
        'to: {file:"src/server/db.js",member:"db"}',
      ),
      ...views,
      "src/views/Safe.vue": `<script setup>${header}</script><template><p v-for="service in rows">{{service.db()}}</p>{{service.other()}}</template>`,
      "src/views/Safe.svelte": `<script>${header}</script>{#each rows as service}<p use:service.db>{service.db()}</p>{/each}`,
      "src/views/Slot.svelte": `<script>${header}</script><Child><svelte:fragment slot="item" let:service>{service.db()}</svelte:fragment></Child>`,
      "src/views/Safe.astro": `---\n${header}\n---\n<p>{items.map(service=>service.db())}</p>`,
    },
  );
  const expected = Object.entries(views)
    .map(([file, text]) =>
      file.endsWith(".astro") ? [all, file, 2, 1] : [all, file, 1, text.indexOf("import ") + 1],
    )
    .toSorted(compareIssues);
  assert.deepEqual(app.check([db]), expected);
  assert.deepEqual(app.check(["src/views"]), expected);
});

test("a third-party client rule cannot borrow a physical Astro plugin's review exemption", () => {
  const flags = `eslint({}, {denyWarnings:true,reviewWarnings:["${all}"]})`;
  const config = {
    host: "eslint",
    plugin: false,
    extra: `
      {files:["**/*.astro"],plugins:{shop},rules:{"${all}":"warn"}},
      {files:["**/*.astro/*.ts"],plugins:{shop:{rules:{"no-raw-db":{create(context){
        return {ImportDeclaration(node){context.report({node,message:"External warning."})}}
      }}}}},rules:{"${all}":"warn"}}`,
  };
  using app = fixture(config, {
    "bretelles.config.ts": project(config)["bretelles.config.ts"].replace("eslint()", flags),
    [invoice]: '---\nimport "../server/db.js";\n---\n<script>import "../server/db.js";</script>',
  });
  const result = app.cli("check", invoice);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  const { reviews, warnings } = JSON.parse(result.stdout);
  assert.deepEqual(
    reviews.map(({ at, guideline }) => [at.line, guideline]),
    [[2, "Use the loader."]],
  );
  assert.deepEqual(
    warnings.map(({ at, guideline, message: text }) => [at.line, guideline, text]),
    [[4, undefined, "External warning."]],
  );
});

test("an inert Astro block cannot claim an identical executable script's import", () => {
  const content = 'import "../server/db.js";';
  using app = fixture(
    { host: "eslint" },
    {
      [invoice]: `<script type="text/plain">${content}</script>
<script type={"application/json"}>${content}</script>
<script>${content}</script>`,
    },
  );
  assert.deepEqual(app.check([db]), [[all, invoice, 3, 9]]);
});
