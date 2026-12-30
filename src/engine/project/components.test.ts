import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeProject, makeWorkspace } from "../../../test/project/fixture.ts";
import { astro, svelte, vue } from "../../formats.ts";
import { listGitFiles, readProject } from "../../index.ts";
import { createFixture } from "../../testing.ts";

const formats = [vue(), svelte(), astro()];

await test("component paths remain resolvable without reading excluded bodies or sources outside the root", () => {
  using app = makeProject({
    "app/src/entry.ts": 'import "../../External.vue"; import "./Secret.vue";',
    "External.vue": "<script/>",
    "app/src/Secret.vue": '<script lang="coffee"></script>',
  });
  const options = { root: join(app.root, "app"), pathsOnly: ["src/Secret.vue"] };

  assert.deepEqual(
    readProject({ ...options, formats })
      .imports()
      .map((edge) => [edge.resolution, edge.target]),
    [
      ["outside", "../External.vue"],
      ["source", "src/Secret.vue"],
    ],
  );
  assert.deepEqual(
    readProject(options)
      .imports()
      .map((edge) => edge.resolution),
    ["asset", "asset"],
  );
});

await test("a local binding in a component script never shadows a global in its neighbors", () => {
  const files = {
    "Widget.vue": '<script setup lang="ts">require("./db.js"); // final comment</script>',
    "Text.svelte": '<script>require("./db.js");</script>',
    "App.astro": '<script>require("./db.js");</script>',
    "entry.ts": 'require("./db.js");',
  };
  using app = makeProject({
    ...files,
    "db.ts": "export {};",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "ESNext", moduleResolution: "bundler" },
    }),
  });
  const before = app.scan({ formats });
  assert.deepEqual(
    before
      .imports()
      .map((edge) => edge.file)
      .toSorted(),
    Object.keys(files).toSorted(),
  );

  app.write(
    "Other.vue",
    '<script setup lang="ts">function require(v:string){return v;} require("./db.js");</script>',
  );
  app.write("Other.svelte", '<script>function require(v){return v;} require("./db.js");</script>');
  app.write(
    "Other.astro",
    "---\nfunction require(v:string){return v;}\n---\n<script>function require(v){return v;}</script>",
  );
  const after = app.scan({ formats });
  assert.deepEqual(after.imports(), before.imports());

  for (const name of Object.keys(files))
    assert.deepEqual(after.modules.get(name), before.modules.get(name));

  assert.equal(after.modules.get("Widget.vue")?.comments[0]?.text, " final comment");
  app.write("Widget.vue", "<script>const x =</script>");
  assert.throws(() => app.scan({ formats }), /Widget\.vue:1 TS1109/);
  app.write("Widget.vue", "<script>if(a)</script>");
  assert.throws(() => app.scan({ formats }), /Widget\.vue:1 TS1109/);
});

await test("component roots stay physical in both directions, including aliases and adjacent declarations", () => {
  using app = makeProject({
    "src/Cart.vue": `<script lang="ts">import data from "./db.js";</script>
<script setup lang="ts">import Screen from "./Screen.svelte";</script>`,
    "src/Cart.d.vue.ts": "export default 0;",
    "src/Screen.svelte": `<script module lang="ts">import { value } from './db.js';</script>
<script lang="ts">import { value } from './db.js';</script>`,
    "src/Page.astro": `---
import Cart from '@/Cart.vue';
---
<script>import Screen from "./Screen.svelte";</script>`,
    "src/entry.ts": `import Page from './Page.astro'; import Cart from '@/Cart.vue'; import type X from './Cart.d.vue.js';`,
    "src/db.ts": "export const value = 42;",
  });
  const dir = join(app.root, "src");
  const original = readdirSync(dir);

  for (const module of ["NodeNext", "Preserve"]) {
    app.write(
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { module, paths: { "@/*": ["./src/*"] } } }),
    );
    const graph = app.scan({ formats, scope: ["src/db.ts"] });
    assert.deepEqual([...graph.selected], ["src/db.ts"]);
    assert.deepEqual(
      [...graph.modules.keys()].toSorted(),
      original.map((name) => `src/${name}`).toSorted(),
    );
    assert.deepEqual(
      graph.imports({ from: "src/entry.ts" }).map((edge) => edge.target),
      ["src/Page.astro", "src/Cart.vue", "src/Cart.d.vue.ts"],
    );
    assert.deepEqual(
      graph.imports({ from: "src/Page.astro" }).map((edge) => [edge.region?.role, edge.target]),
      [
        ["server", "src/Cart.vue"],
        ["client", "src/Screen.svelte"],
      ],
    );
    assert.deepEqual(
      graph
        .imports()
        .filter((edge) => edge.target === "src/db.ts")
        .map((edge) => edge.region?.role),
      ["normal", "module", "instance"],
    );
    assert.equal(graph.imports({ from: "src/Cart.vue" })[1]?.region?.role, "setup");
  }

  assert.deepEqual(readdirSync(dir), original);
  assert.equal(readFileSync(join(dir, "Cart.d.vue.ts"), "utf8"), "export default 0;");
  assert.equal(app.scan().files.has("src/Page.astro"), false);
});

await test("external script sources are edges, never code inlined into the importer", () => {
  using app = makeProject({
    "Page.astro": `<script src="./db.ts"></script>
<script src="https://cdn.example.com/client.js"></script>
<script type="application/json">{"text":"import('./missing')"}</script>
<script src={other} />`,
    "Cart.vue": `<script lang="ts" src="./db.ts"></script>`,
    "Screen.svelte": `<script src="./db.ts"></script><p>Hello</p>`,
    "db.ts": `import "./inner.js";`,
    "inner.ts": "export {};",
  });
  const graph = app.scan({ formats });
  const edges = graph.imports({ from: "Page.astro" });
  assert.deepEqual(
    edges.map((edge) => [edge.resolution, edge.target, edge.column, edge.region?.role]),
    [
      ["source", "db.ts", 9, "client"],
      ["external", null, 9, "client"],
    ],
  );
  assert.equal(graph.modules.get("Page.astro")?.computed[0]?.line, 4);
  assert.deepEqual(
    graph.imports({ from: "Cart.vue" }).map((edge) => [edge.target, edge.region?.role]),
    [["db.ts", "normal"]],
  );
  assert.deepEqual(graph.imports({ from: "Screen.svelte" }), []);
  assert.equal(graph.imports({ from: "db.ts" })[0]?.target, "inner.ts");
});

await test("template expressions preserve decoded offsets and keep computed imports opaque", () => {
  const snippets = {
    "Cart.vue": `<template><p :title="ok &amp;&amp; import('./db.js')">{{ /* eslint-disable foo */ import(other) }}</p></template>`,
    "Screen.svelte": `<p title={ok && import('./db.js')}>{ /* eslint-disable foo */ import(other) }</p>`,
    "Page.astro": `<p title={ok && import('./db.js')}>{ /* eslint-disable foo */ import(other) }</p>`,
  };
  using app = makeProject({ ...snippets, "db.ts": "export {};" });
  const graph = app.scan({ formats });

  for (const [file, text] of Object.entries(snippets)) {
    const module = graph.modules.get(file);
    assert.ok(module);
    const [edge] = module.dependencies;
    assert.equal(edge?.region?.role, "template");
    assert.equal(edge?.target, "db.ts");
    assert.equal(edge?.column, text.indexOf("import(") + 1);
    assert.equal(edge?.specifierAt?.column, text.indexOf("'./db.js'") + 1);
    assert.deepEqual(
      module.computed.map((n) => [n.kind, n.column]),
      [["import", text.indexOf("import(other)") + 1]],
    );
    assert.deepEqual(
      module.comments.map((n) => n.column),
      [text.indexOf("/*") + 1],
    );
  }
});

await test("component settings honor referenced configs, importsOnly and in-memory edits", () => {
  using app = makeProject({
    "tsconfig.json": JSON.stringify({
      files: [],
      references: [{ path: "app.json" }, { path: "other.json" }],
    }),
    "app.json": JSON.stringify({
      extends: "./configs/base.json",
      compilerOptions: { paths: { "@/*": ["./web/*"] } },
    }),
    "configs/base.json": JSON.stringify({ include: ["../web/**/*.vue", "../web/**/*.ts"] }),
    "other.json": JSON.stringify({
      include: ["**/*"],
      exclude: ["web"],
      compilerOptions: { paths: { "@/*": ["./other/*"] } },
    }),
    "web/Cart.vue": `<script setup>import db from '@/db.js';</script>`,
    "web/db.ts": "export {};",
    "other/db.ts": "export {};",
  });
  const file = "web/Cart.vue";
  const graph = app.scan({ formats, importsOnly: [file] });
  assert.equal(graph.additionalImports[0]?.target, "web/db.ts");
  assert(!graph.modules.has(file));
  assert.equal(app.scan({ formats, pathsOnly: [file] }).imports().length, 0);
  assert.equal(
    app
      .scan({
        formats,
        edits: { [file]: `<script setup>import db from '../other/db.js';</script>` },
      })
      .imports()[0]?.target,
    "other/db.ts",
  );
  assert.equal(app.scan({ formats }).imports()[0]?.target, "web/db.ts");
  assert.throws(
    () =>
      app.scan({
        formats,
        edits: { [file]: `<script setup lang="ts">\nconst broken = ;\n</script>` },
      }),
    /web\/Cart.vue:2 TS/,
  );
  assert.throws(
    () => app.scan({ formats, edits: { [file]: `<script lang="coffee">x</script>` } }),
    /Cart.vue.*coffee/,
  );
});

await test("workspace exports and Git inventories retain component identity", () => {
  const file = "packages/labels/src/Screen.svelte";
  const files = {
    ...makeWorkspace(),
    [file]: "<p>Hello</p>",
    "packages/labels/package.json": JSON.stringify({
      name: "@studio/labels",
      type: "module",
      exports: { ".": "./src/Screen.svelte" },
    }),
  };
  using workspace = makeProject(files);
  const [edge] = workspace.scan({ formats }).imports();
  assert.equal(edge?.target, file);
  assert.equal(edge?.resolution, "package_export");

  using git = createFixture({
    files: {
      "App.vue": "<template>Hello</template>",
      "Page.astro": "",
      "Screen.svelte": "",
      "ignored.vue": "",
      ".gitignore": "ignored.vue",
    },
    from: "git",
  });
  assert.deepEqual(listGitFiles({ root: git.root, formats: [vue(), svelte()] }), [
    "App.vue",
    "Screen.svelte",
  ]);
});

await test("only module scripts expose bindings and forwards keep the original dependency", () => {
  using app = makeProject({
    "db.ts": `export type Order = {id:string}; export const name = "db";`,
    "App.vue": `<script lang="ts">export { name } from "./db.js";</script><script setup lang="ts">export type { Order } from "./db.js";</script>`,
    "App.svelte": `<script module>export { name } from "./db.js";</script><script>export let value; export function submit(a,b,c){console.log(a,b,c)}</script>`,
    "App.astro": `---
export { name } from "./db.js";
export const routes = api.chain(1);
---
<script>export const routes = api.chain(2); export {name as client} from "./db.js"; const run=(a,b,c)=>alert(a+b+c);</script>`,
  });
  const graph = app.scan({ formats });
  const ast = graph.modules.get("App.astro");
  const svelteModule = graph.modules.get("App.svelte");
  const vueModule = graph.modules.get("App.vue");
  assert.ok(ast && svelteModule && vueModule);
  assert.deepEqual([...ast.declarations], ["name", "routes"]);
  assert.deepEqual(
    ast.values.map((item) => item.line),
    [3],
  );
  assert.deepEqual(
    ast.chains.map((item) => item.line),
    [3],
  );
  assert.deepEqual(
    ast.signatures.map((item) => item.name),
    ["run"],
  );
  assert.ok(ast.globals.some((item) => item.path[0] === "alert"));
  assert.deepEqual(
    ast.dependencies.map((edge) => edge.region?.role),
    ["server", "client"],
  );
  assert.deepEqual([...svelteModule.declarations], ["name"]);
  assert.deepEqual(
    svelteModule.signatures.map((item) => item.name),
    ["submit"],
  );
  assert.deepEqual([...vueModule.declarations], ["name", "Order"]);

  for (const module of [ast, svelteModule, vueModule]) {
    assert.deepEqual(
      module.forwards.map((f) => module.dependencies.indexOf(f.dependency)),
      module === vueModule ? [0, 1] : [0],
    );
  }
});

await test("a component claimed by competing referenced configs needs an explicit owner", () => {
  using app = makeProject({
    "tsconfig.json": JSON.stringify({
      files: [],
      references: [{ path: "a.json" }, { path: "b.json" }],
    }),
    "a.json": JSON.stringify({ include: ["ui"], compilerOptions: { paths: { "@/*": ["./a/*"] } } }),
    "b.json": JSON.stringify({
      files: ["ui/Page.astro"],
      compilerOptions: { paths: { "@/*": ["./b/*"] } },
    }),
    "ui/Page.astro": `---
import db from "@/db.js";
---`,
    "a/db.ts": "export default 1;",
    "b/db.ts": "export default 2;",
  });
  assert.throws(() => app.scan({ formats }), /Ambiguous TypeScript project for ui\/Page.astro/);
  const target = app.scan({ formats, tsconfig: "b.json" }).imports()[0]?.target;
  assert.equal(target, "b/db.ts");
});

await test("Vue maps v-for and inline statements through decoded attributes", () => {
  const text = `<template>
  <button v-for="order in (ready &amp;&amp; import('./db.js'))" @click="track(); import(&#39;./db.js&#39;)">{{order}}</button>
</template>`;
  using app = makeProject({ "Page.vue": text, "db.ts": "export {};" });
  const module = app.scan({ formats }).modules.get("Page.vue");
  assert.ok(module);
  const line = text.split("\n")[1] ?? "";
  assert.deepEqual(
    module.dependencies.map((edge) => [
      edge.line,
      edge.column,
      edge.specifierAt?.column,
      edge.target,
    ]),
    [
      [2, line.indexOf("import(") + 1, line.indexOf("'./db") + 1, "db.ts"],
      [2, line.lastIndexOf("import(") + 1, line.indexOf("&#39;") + 1, "db.ts"],
    ],
  );
});

await test("Vue dynamic directive arguments retain the raw positions of expressions", () => {
  const text = `<template><Table :[column.key]="title" @[events[i]]="track"><template #[slots.name]><p :[import(key)]="import('./db.js')" /></template></Table></template>`;
  using app = makeProject({ "View.vue": text, "db.js": "export {};" });
  const module = app.scan({ formats }).modules.get("View.vue");
  assert.equal(module?.computed[0]?.column, text.indexOf("import(key)") + 1);
  assert.equal(module?.dependencies[0]?.column, text.lastIndexOf("import(") + 1);
});

await test("Astro classifies executable script types separately from data and computed types", () => {
  const file = "Page.astro";
  using app = makeProject({
    [file]: `<script type="module" src="./db.js"/>
<script type="TEXT/JAVASCRIPT">import (("./db.js"))</script>
<script type="application/json">{"text":"import('./ignore') // eslint-disable"}</script>
<script type={"text/plain"}>import './ignore'</script>
<script type="application/ld+json" data-in={import('./db.js')}>{}</script>`,
    "db.js": "export {};",
  });
  const graph = app.scan({ formats });
  assert.deepEqual(
    graph.imports().map((edge) => [edge.line, edge.region?.role, edge.target]),
    [
      [1, "client", "db.js"],
      [2, "client", "db.js"],
      [5, "template", "db.js"],
    ],
  );
  assert.deepEqual(graph.modules.get(file)?.comments, []);
  app.write(file, "<script type={mode}>x()</script>");
  assert.throws(() => app.scan({ formats }), /Page\.astro.*script type/);
  app.write(file, '<script lang="coffee">x()</script>');
  assert.throws(() => app.scan({ formats }), /Page\.astro.*coffee/);
});

await test("namespace selections follow static, opaque and shadowed reads in component templates", () => {
  const header = 'import * as service from "./db.js";';
  const cases: Record<string, [string, (string | null)[]]> = {
    "Visible.vue": [
      `<script>${header}</script><script setup>const n=0;</script><template>{{service.db()}}</template>`,
      ["db"],
    ],
    "Options.vue": [`<script>${header}</script><template>{{service.db()}}</template>`, []],
    "Child.vue": [
      `<script setup>${header}</script><template><Child :value="service" /></template>`,
      [null],
    ],
    "Hidden.vue": [
      `<script setup>${header}</script><template>
      <p v-for="({client:service},id) in rows">{{service.db()}}</p>
      <Child v-slot="{service}">{{service.db()}}</Child>
      <p>{{items.map(service=>service.db())}}</p>
      <p>{{obj.service.db()}}</p>
    </template>`,
      [],
    ],
    "Visible.svelte": [`<script module>${header}</script><p>{service?.ok()}</p>`, ["ok"]],
    "Directives.svelte": [
      `<script>${header}</script>
      <p use:service.db transition:service.show>Testing</p>
      {#each items as item (item.id)}<div animate:service.move>{item}</div>{/each}`,
      ["db", "show", "move"],
    ],
    "Hidden.svelte": [
      `<script>${header}</script>
      {#each items as service}<p use:service.db>{service.db()}</p>{/each}
      <Child let:service>{service.db()}</Child>
      {#snippet row(service)}{service.db()}{/snippet}
      {#await items then service}{service.db()}{/await}`,
      [],
    ],
    "Visible.astro": [
      `---\n${header}\n---\n<p>{service['db'].list()}</p><script>service.secret();</script>`,
      ["db"],
    ],
    "Opaque.astro": [`---\n${header}\n---\n<p>{service[key]()}</p>`, [null]],
    "Computed.astro": [
      `---\n${header}\n---\n<p>{items.map(row=>{ const {[service.key]: value}=row; return value })}</p>`,
      ["key"],
    ],
    "Hidden.astro": [
      `---\n${header}\n---\n<p>{items.map(service=>service.db())}</p><p>{obj.service.db()}</p>
      <p>{items.map(row=>{const {service}=row;return service.db()})}</p>`,
      [],
    ],
  };
  using app = makeProject({
    "db.js": "export const db=1;",
    ...Object.fromEntries(Object.entries(cases).map(([name, [source]]) => [name, source])),
  });
  const graph = app.scan({ formats });

  for (const [name, [, expected]] of Object.entries(cases)) {
    assert.deepEqual(
      graph.imports({ from: name })[0]?.selections.map((s) => s.name),
      expected,
      name,
    );
  }
});

await test("a binding shared between scripts keeps its scope inside its component", () => {
  const header = `import * as service from "./db.js";
export function require(label){return label;}`;
  using app = makeProject({
    "db.js": "export const db=1;",
    "Screen.svelte": `<script module>${header}</script>
<script>service.db();service?.ok();service["items"]();items.map(service=>service.hidden());require("./other.js");</script>
<p>{service.name}</p>`,
    "Same.vue": `<script>${header}</script>
<script setup>const service={db(){}};require("./other.js");</script><template>{{service.db()}}</template>`,
    "TypeOnly.vue": `<script lang="ts">import type {require} from "./db.js"</script>
<script setup lang="ts">require("./other.js");</script>`,
    "Other.vue": `<script setup>require("./other.js");</script>`,
    "other.js": "export {};",
  });
  const graph = app.scan({ formats });
  const screen = graph.modules.get("Screen.svelte");
  assert.ok(screen);
  assert.deepEqual(screen.dependencies[0]?.selections.map((s) => s.name).toSorted(), [
    "db",
    "items",
    "name",
    "ok",
  ]);
  assert.deepEqual(
    screen.globals.map((g) => g.path[0]),
    ["items", "items"],
  );
  assert.equal(screen.directExports[0]?.usedLocally, true);
  assert.deepEqual(graph.imports({ from: "Same.vue" })[0]?.selections, []);
  assert.deepEqual(
    graph.imports({ target: "other.js" }).map((edge) => edge.file),
    ["Other.vue", "TypeOnly.vue"],
  );
});
