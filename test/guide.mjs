import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function snippets(text, heading) {
  const section = heading ? text.split(`### ${heading}\n`)[1]?.split("\n### ")[0] : text;
  assert.ok(section, `Missing guide section: ${heading}`);
  return Array.from(section.matchAll(/```tsx?\n([\s\S]+?)```/gu), (match) => match[1]);
}

function application(cwd, name) {
  const bin = join(cwd, "node_modules/.bin");
  const root = join(cwd, name);
  const config = join(root, "bretelles.config.ts");
  const put = (file, content) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  const run = (status, ...args) => {
    const result = spawnSync(join(bin, "bretelles"), args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result.stdout;
  };
  const issues = (status) => JSON.parse(run(status, "check", "--json")).issues;
  const compile = (...flags) =>
    execFileSync(
      join(bin, "tsc"),
      ["--strict", "--module", "nodenext", "--types", "node", ...flags],
      { cwd: root },
    );
  const typecheck = (...files) => compile("--noEmit", "--allowImportingTsExtensions", ...files);
  const test = (file, expected = 0) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", file],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      },
    );
    assert.equal(status, expected, stdout + stderr);
    return stdout + stderr;
  };
  put("package.json", '{"private":true,"type":"module"}');
  return { root, config, put, run, issues, compile, typecheck, test };
}

export async function checkGuide(t, cwd) {
  const doc = (file) => readFileSync(join(cwd, "node_modules/bretelles", file), "utf8");
  const catalog = application(cwd, "catalog");
  catalog.put(
    "bretelles.config.ts",
    'throw Error("Never load project code to discover presets.");',
  );
  const list = JSON.parse(catalog.run(0, "presets", "--json"));
  const guides = Object.fromEntries(
    [...list.map(({ name }) => name), "extend"].map((name) => {
      const detail = JSON.parse(catalog.run(0, "presets", name, "--json"));
      return [name, detail];
    }),
  );

  await t.test("the offline catalog covers every public preset and its examples typecheck", () => {
    const exported = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import * as presets from "bretelles/presets"; console.log(JSON.stringify(Object.keys(presets)));',
      ],
      { cwd, encoding: "utf8" },
    );
    assert.deepEqual(list.map(({ name }) => name).toSorted(), JSON.parse(exported).toSorted());
    assert.match(catalog.run(0, "presets"), /headlessFeatures\(\)/u);
    assert.match(catalog.run(0, "presets", "hosts"), /hosts\/desktop/u);
    const help = catalog.run(0, "check", "--help");
    assert.match(help, /forbid-import.*forbid-reachable-import/u);
    assert.match(help, /forbid-file/u);
    assert.match(help, /bretelles presets extend/u);
    const local = catalog.run(0, "presets", "extend");
    assert.match(local, /testProject\(project,/u);
    assert.match(local, /testAdoption\(project,/u);
    catalog.run(2, "presets", "unknown");
    catalog.run(2, "presets", "hosts", "react");
    const configs = Object.entries(guides).map(([name, { example, markdown }]) => {
      assert.ok(doc("PRESETS.md").includes(markdown));
      assert.ok(example.includes("defineProject"));
      const file = `${name}.ts`;
      catalog.put(file, example);
      return file;
    });
    catalog.put("rules.ts", snippets(guides.operationRegistry.markdown)[1]);
    execFileSync(
      join(cwd, "node_modules/.bin/tsc"),
      ["--strict", "--module", "nodenext", "--noEmit", "--types", "node", "rules.ts", ...configs],
      { cwd: catalog.root },
    );
  });

  await t.test(
    "the generated policy runs the orders example and rejects changes at each boundary",
    () => {
      const { root, config, put, run, issues } = application(cwd, "headless");
      assert.match(run(0, "init", "--help"), /--headless/);
      run(2, "init", "--unknown");
      run(2, "init", "--headless", "--headless");
      assert.equal(existsSync(config), false);
      run(0, "init", "--react", "--headless");
      const starter = readFileSync(config, "utf8");
      run(2, "init", "--headless");
      assert.equal(readFileSync(config, "utf8"), starter);
      const [policy, ...files] = snippets(
        doc("README.md").split("## Share business operations")[1].split("## See a boundary")[0],
      );
      assert.equal(starter.replace(/^\/\/.*\n/gmu, ""), policy);
      for (const source of files) put(source.split("\n")[0].slice(3), source);
      assert.deepEqual(issues(0), []);
      assert.equal(
        execFileSync(process.execPath, ["src/cli/quote.ts"], {
          cwd: root,
          encoding: "utf8",
        }).trim(),
        "2400",
      );
      put("policies/portable.ts", guides.portableModule.example);
      put(
        "fixtures/consumer.ts",
        [
          'import { quote } from "./src/features/orders/quote.public.ts";',
          'if (quote({quantity: 2}).totalInCents !== 2400) throw new Error("Incorrect price");',
        ].join("\n"),
      );
      put(
        "consumer.test.ts",
        [
          'import { verifyConsumer } from "bretelles/testing";',
          'import { pricing } from "./policies/portable.ts";',
          'verifyConsumer(pricing, { entry: "fixtures/consumer.ts", runtime: "node" });',
        ].join("\n"),
      );
      execFileSync(process.execPath, ["consumer.test.ts"], { cwd: root });
      put("src/cli/quote.ts", 'import "../features/orders/contract.ts";');
      put("src/features/orders/view.tsx", "export const page = <span />;");
      put("src/features/orders/workflow.public.ts", 'import type { Actor } from "xstate";');
      put(
        "src/features/orders/machine.ts",
        'export function load(force?: boolean) { return fetch("/"); }',
      );
      put(
        "src/renderer/quote.tsx",
        [
          'import { useEffect, useState } from "react";',
          "export function Quote() {",
          "  const [price, setPrice] = useState(0);",
          "  useEffect(() => setPrice(price + 1), [price]);",
          "  return <output>{price}</output>;",
          "}",
        ].join("\n"),
      );
      assert.deepEqual(
        issues(1)
          .map((item) => item.ruleId ?? item.code)
          .toSorted(),
        [
          "named_options",
          "private_import",
          "react/effect-cycle",
          "restricted_jsx",
          "workflow/api",
          "workflow/effects",
        ],
      );
    },
  );

  await t.test("the strict React example still checks feedback in an approved adapter", () => {
    const { put, issues, typecheck } = application(cwd, "strict-react");
    const [policy] = snippets(guides.react.markdown, "Reserve effects for adapters");
    put("bretelles.config.ts", policy);
    typecheck("bretelles.config.ts");
    const clock = [
      'import { useState, useEffect } from "react";',
      "export function useClock() {",
      "  const [tick, setTick] = useState(0);",
      "  useEffect(() => setTick(tick + 1), [tick]);",
      "  return tick;",
      "}",
    ].join("\n");
    put("src/clock/binding.ts", clock);
    put("src/page.ts", clock);
    assert.deepEqual(
      issues(1).map(({ file, ruleId }) => [file, ruleId]),
      [
        ["src/clock/binding.ts", "react/effect-cycle"],
        ["src/page.ts", "react/no-product-effects"],
      ],
    );
  });

  await t.test("the caller test catches a copied price at the discount threshold", () => {
    const { put, run, issues, test, typecheck } = application(cwd, "pricing");
    const [proof] = snippets(guides.react.markdown, "Test a decision at the caller");
    const file = "src/renderer/total.test.ts";
    run(0, "init", "--headless", "--react");
    put(file, proof);
    put(
      "src/features/orders/quote.public.ts",
      `export function quote({quantity}:{quantity:number}){
        return {totalInCents: quantity * (quantity >= 10 ? 90 : 100)};
      }`,
    );
    put(
      "src/renderer/total.ts",
      "export const displayedTotal = (quantity:number) => quantity * (quantity > 10 ? 90 : 100);",
    );
    typecheck(file);
    assert.deepEqual(issues(0), []);
    assert.match(test(file, 1), /1000 !== 900/u);
    put(
      "src/renderer/total.ts",
      `import { quote } from "../features/orders/quote.public.ts";
       export const displayedTotal = (quantity:number) => quote({quantity}).totalInCents;`,
    );
    typecheck(file);
    assert.deepEqual(issues(0), []);
    test(file);
  });

  await t.test("the documented hosts and the local extension keep the same public caller", () => {
    const { put, issues } = application(cwd, "hosts");
    put("bretelles.config.ts", guides.hosts.example);
    put("src/features/orders/quote.public.ts", "export const quote = () => 1200;");
    for (const host of ["cli", "mcp", "renderer"]) {
      put(
        `src/${host}/quote.ts`,
        'import { quote } from "../features/orders/quote.public.ts"; quote();',
      );
    }
    assert.deepEqual(issues(0), []);
    put("src/cli/quote.ts", 'import "../renderer/view.public.ts";');
    put("src/renderer/view.public.ts", "export const title = 'Quote';");
    assert.deepEqual(
      issues(1).map((item) => item.ruleId),
      ["hosts/desktop"],
    );
    put("bretelles.config.ts", guides.extend.example);
    put(
      "src/features/orders/quote.public.ts",
      'export function quote(force?: boolean) { return fetch("/"); }',
    );
    assert.deepEqual(
      issues(1)
        .map((item) => item.ruleId ?? item.code)
        .toSorted(),
      ["named_options", "shop/orders-network"],
    );
  });

  await t.test("a team can test its installed rule and the real file it protects", () => {
    const { root, config, put, issues, test, typecheck } = application(cwd, "team");
    const [policy, proof] = snippets(guides.extend.markdown, "Turn a team decision into a check");
    assert.ok(policy && proof, "Ship a config and its executable policy test.");
    put("bretelles.config.ts", policy);
    put("policy.test.ts", proof);
    const file = "src/ui/orders.ts";
    const caller = "export const show = (client: {list(): number}) => client.list();";
    put(file, caller);
    put("src/database/client.public.ts", "export const query = () => 42;");
    const read =
      'import { query } from "../database/client.public.ts"; export const list = () => query();';
    put("src/services/orders.public.ts", read);
    typecheck("policy.test.ts");
    function verify(status, match) {
      const output = test("policy.test.ts", status);
      if (match) assert.match(output, match);
    }
    assert.deepEqual(issues(0), []);
    verify(0);
    assert.equal(readFileSync(join(root, file), "utf8"), caller);
    put(file, read);
    assert.deepEqual(
      issues(1).map((item) => item.ruleId),
      ["ui/no-database"],
    );
    put(file, caller);
    for (const broken of [
      policy.replace('"src/ui"', '"src/uis"'),
      'import { defineProject } from "bretelles"; export default defineProject({});',
    ]) {
      put("bretelles.config.ts", broken);
      assert.deepEqual(issues(0), []);
      verify(1, /ui\/no-database/u);
    }
    put("bretelles.config.ts", policy);
    renameSync(join(root, file), join(root, "src/ui/moved.ts"));
    verify(1, /src\/ui\/orders\.ts/u);
    assert.equal(readFileSync(config, "utf8"), policy);
  });

  await t.test(
    "explains a clean caller, empty scopes, observed exceptions and import priority",
    () => {
      const { put, run, issues } = application(cwd, "coverage");
      const root = "src/features";
      const caller = `${root}/orders/screen.ts`;
      const entry = `${root}/orders/api.public.ts`;
      const moved = "src/view/screen.ts";
      const config = `import { defineProject, defineRules, files, imports } from "bretelles";
import { headlessFeatures } from "bretelles/presets";
export default defineProject({
  presets:[headlessFeatures()],
  rules:[defineRules({
    "team/react":{kind:"forbid-import",from:files({under:"src/features/orders"}),
      target:imports({specifier:"react"}), message:"Call the orders operation from the adapter."},
    "team/typo":{kind:"forbid-global",from:files({under:"src/uis"}),names:["fetch"],message:"Use a port."},
    "team/excluded":{kind:"forbid-import",from:files({under:"src/features",except:[{basename:"screen.ts"}]}),
      target:"react",message:"Move React to the adapter."},
  })],
});`;
      put("bretelles.config.ts", config);
      put(caller, "");
      put(entry, "export const order=1;");
      put(moved, "");
      assert.deepEqual(issues(0), []);
      const inspect = (file, status = 0) =>
        JSON.parse(run(status, "check", "--explain", file, "--json"));
      const { sources, coverage } = inspect(caller);
      assert.deepEqual(sources[0].entries, [entry]);
      assert.equal(coverage[0].origin, "project");
      assert.deepEqual(coverage[0].selected, [{ file: caller, status: "eligible" }]);
      assert.equal(coverage[0].findings, 0);
      assert.equal(coverage[1].eligible, 0);
      assert.equal(coverage[2].selected[0].status, "excluded");
      assert.equal(coverage[3].origin, "preset");
      assert.equal(inspect(moved).coverage[0].selected[0].status, "outside");
      assert.match(
        run(0, "check", "--explain", caller),
        /\[team\/react\] eligible[\s\S]+Call the orders operation/u,
      );
      assert.match(run(0, "check", "--discover"), /\[team\/typo\].*0 eligible/u);
      const discovered = JSON.parse(run(0, "check", "--discover", "--json"));
      assert.equal(discovered.coverage[0].selected, undefined);
      assert.equal(discovered.coverage[0].eligible, 2);
      put(caller, 'import "react";');
      const first = inspect(caller, 1);
      assert.equal(first.issues[0].ruleId, "team/react");
      assert.equal(first.coverage[0].findings, 1);
      put(
        "bretelles.config.ts",
        config.replace('specifier:"react"', `specifier:"react",except:[{from:"${caller}"}]`),
      );
      const next = inspect(caller, 1);
      assert.equal(next.coverage[0].exceptedImports, 1);
      assert.equal(next.coverage[0].findings, 0);
      assert.equal(next.issues[0].ruleId, "headless/dependencies");
      assert.deepEqual(next.issues, issues(1));
      const stale = "src/features/orders/old.public.ts";
      put(caller, `import "./api.public.ts";`);
      put("bretelles.config.ts", config.replace('specifier:"react"', `to:"${stale}"`));
      const movedTarget = inspect(caller);
      assert.equal(movedTarget.coverage[0].selected[0].status, "eligible");
      assert.deepEqual(movedTarget.coverage[0].missingTargets, [stale]);
      assert.equal(movedTarget.coverage[0].missing, undefined);
      for (const flags of [["--explain", caller], ["--discover"]]) {
        assert.ok(run(0, "check", ...flags).includes(`missing targets ${stale}`));
      }
      put("bretelles.config.ts", config.replace('specifier:"react"', `to:"${entry}"`));
      assert.equal(inspect(caller, 1).issues[0].ruleId, "team/react");
    },
  );

  await t.test("traces the compiler config and installed package behind an alias", () => {
    const { put, run, issues, compile } = application(cwd, "aliases");
    const file = "src/ui/run.ts";
    put(
      "package.json",
      JSON.stringify({
        type: "module",
        private: true,
        imports: {
          "#machine": "xstate",
          "#split": { types: "xstate", import: "bretelles" },
        },
      }),
    );
    put("tsconfig.json", JSON.stringify({ compilerOptions: { module: "nodenext" } }));
    put(
      "bretelles.config.ts",
      `import {defineProject, defineRules, imports} from "bretelles";
export default defineProject({rules:[defineRules({
  "app/no-machine":{kind:"forbid-import",target:imports({resolvedPackages:["xstate"]}),message:"Use the workflow API."},
})]});`,
    );
    put(file, 'import "#machine"; import "not-a-package";');
    const { dependencies } = JSON.parse(run(1, "check", file, "--trace-imports", "--json"));
    assert.equal(dependencies[0].tsconfig, "tsconfig.json");
    assert.equal(dependencies[0].external.package, "xstate");
    assert.equal(dependencies[1].external.status, "unresolved");
    const trace = run(1, "check", file, "--trace-imports");
    assert.match(trace, /"#machine".*tsconfig\.json.*package xstate/u);
    assert.match(trace, /"not-a-package".*unresolved/u);
    assert.deepEqual(
      issues(1).map((item) => item.ruleId),
      ["app/no-machine"],
    );
    put(file, 'import "xstate-neighbor";');
    assert.deepEqual(issues(0), []);
    put(file, 'import { type AnyActorRef } from "#split"; export type Handle = AnyActorRef;');
    compile("--noEmit", "--verbatimModuleSyntax", "--skipLibCheck");
    const mixed = JSON.parse(run(1, "check", file, "--trace-imports", "--json"));
    assert.deepEqual(
      mixed.issues.map((item) => item.ruleId),
      ["app/no-machine"],
    );
    assert.deepEqual(
      mixed.dependencies.map((edge) => [edge.phase, edge.external.package]),
      [
        ["runtime", "bretelles"],
        ["type", "xstate"],
      ],
    );
    put(
      "bretelles.config.ts",
      `import {defineProject, defineRules, imports} from "bretelles";
export default defineProject({rules:[defineRules({
  "app/no-platform":{kind:"forbid-import",target:imports({specifier:"#split",resolvedPackages:["xstate","bretelles"]}),message:"Use the workflow API."},
})]});`,
    );
    put(file, 'import "#split";');
    run(0, "check", "--baseline", "init");
    run(0, "check", "--ratchet");
    put(file, 'import { type AnyActorRef } from "#split"; export type Handle = AnyActorRef;');
    assert.equal(issues(1).length, 1);
    assert.match(run(1, "check", "--ratchet"), /type xstate/u);
    const change = JSON.parse(run(1, "check", "--ratchet", "--json")).adoption.comparison;
    assert.equal(change.known, 1);
    assert.deepEqual(
      change.added.map((item) => item.entry.dependency),
      [{ specifier: "#split", phase: "type", package: "xstate" }],
    );
  });

  await t.test("the path example guides an edit and ratchets by origin and destination", () => {
    const { test, typecheck, put, run, issues } = application(cwd, "paths");
    const [policy, proof] = snippets(guides.extend.markdown, "Restrict a dependency path");
    put("bretelles.config.ts", policy);
    put("policy.test.ts", proof);
    const ui = "src/ui/orders.ts";
    const main = "src/main/process.ts";
    const service = "src/services/orders.public.ts";
    const db = "src/database/client.public.ts";
    const via = 'import "../services/orders.public.ts";';
    const read = 'import "../database/client.public.ts";';
    put(ui, "");
    put(main, via);
    put(service, read);
    put(db, "export const total = 42;");
    typecheck("policy.test.ts");
    test("policy.test.ts");
    assert.deepEqual(issues(0), []);
    run(0, "check", "--baseline", "init");
    put(ui, via);
    const [issue] = issues(1);
    const route = [ui, service, db];
    assert.deepEqual(issue.route, route);
    assert.equal(issue.message, "Use the injected orders client.");
    assert.equal(issue.steps.length, 2);
    assert.deepEqual(JSON.parse(run(1, "check", "--json", service)).issues, [issue]);
    run(0, "check", main);
    const text = run(1, "check", ui);
    assert.ok(
      text.includes("[restricted_path] [ui/no-database]") && text.includes(route.join(" → ")),
      text,
    );
    const ratchet = run(1, "check", "--ratchet");
    assert.ok(ratchet.includes(route.join(" → ")), ratchet);
    const { adoption } = JSON.parse(run(1, "check", "--ratchet", "--json"));
    assert.deepEqual(
      adoption.comparison.added.map((item) => item.issue),
      [issue],
    );
    assert.equal(adoption.status, "regression");
    put(ui, "");
    run(0, "check", "--ratchet");
  });

  await t.test(
    "the declaration and caller tests catch different leaks in the public result",
    () => {
      const { test, typecheck, put, issues } = application(cwd, "facade");
      const [contract] = snippets(guides.extend.markdown, "Test a public result");
      put("policy.test.ts", contract);
      put(
        "bretelles.config.ts",
        'import {defineProject} from "bretelles"; export default defineProject({});',
      );
      put(
        "src/features/orders/sql.ts",
        'export interface Row {id:string; dbRevision:number} export function query():Row {return {id:"a", dbRevision:7};}',
      );
      const verify = (method, expected) => {
        put(
          "src/features/orders/list.public.ts",
          `import {query} from "./sql.ts"; export function ${method}`,
        );
        assert.deepEqual(issues(0), []);
        const stdout = test("policy.test.ts", expected ? 1 : 0);
        assert.ok(stdout.includes(`# fail ${expected}`), stdout);
        return stdout;
      };
      assert.match(
        verify("list(){return query();}", 2),
        /list\.public\.ts → src\/features\/orders\/sql\.ts/u,
      );
      assert.match(verify("list():{id:string}{return query();}", 1), /dbRevision/u);
      verify("list(){return {id:query().id};}", 0);
      typecheck("policy.test.ts");
      put(
        "src/features/orders/sql.ts",
        'declare global { interface StorageRow {id:string} } export function query():StorageRow{return {id:"a"}}',
      );
      assert.match(verify("list():StorageRow{return query();}", 1), /TS(?:2304|2552).*StorageRow/u);
      verify("list(){return {id:query().id};}", 0);
    },
  );

  await t.test("the transport policy keeps a renamed capability in its owner", () => {
    const { put, issues, run, typecheck } = application(cwd, "transport");
    const [policy] = snippets(guides.extend.markdown, "Keep a capability in an adapter");
    put("bretelles.config.ts", policy);
    typecheck("bretelles.config.ts");
    const transport = "src/desktop/transport.ts";
    put(
      transport,
      'import {ipcRenderer as bus} from "electron"; export const list=()=>bus.invoke("orders");',
    );
    assert.deepEqual(issues(0), []);
    put(transport, 'export {ipcRenderer as port} from "electron";');
    assert.deepEqual(
      issues(1).map((item) => item.ruleId),
      ["desktop/no-raw-ipc"],
    );
    assert.match(run(1, "check", "--trace-imports", transport), /forwards ipcRenderer/u);
    const stored = 'import {ipcRenderer as bus} from "electron"; const key="bridge";';
    put(transport, `${stored} const api={[key]:bus}; export {api};`);
    assert.equal(issues(1)[0].ruleId, "desktop/no-raw-ipc");
    put(transport, `${stored} const api={[key]:()=>bus.invoke("orders")}; export {api};`);
    assert.deepEqual(issues(0), []);
  });

  await t.test("a screen cannot move outside the team's declared roots unnoticed", () => {
    const { put, run, test, typecheck, issues } = application(cwd, "classification");
    const [config, proof] = snippets(guides.extend.markdown, "Reject unclassified files");
    const ui = "src/ui/orders.ts";
    const moved = "src/screens/orders.ts";
    const client = "export const total = (read: () => number) => read();";
    put("bretelles.config.ts", config);
    put("policy.test.ts", proof);
    put(ui, client);
    put("src/database/client.public.ts", "export const query = () => 42;");
    typecheck("policy.test.ts");
    test("policy.test.ts");
    assert.deepEqual(issues(0), []);
    run(0, "check", "--baseline", "init");
    put(
      moved,
      'import {query} from "../database/client.public.js"; export const total = () => query();',
    );
    run(0, "check", ui);
    const { coverage, issues: findings } = JSON.parse(
      run(1, "check", "--explain", "--json", moved),
    );
    assert.deepEqual(coverage[0].selected, [{ file: moved, status: "eligible" }]);
    assert.deepEqual(coverage[1].selected, [{ file: moved, status: "outside" }]);
    assert.deepEqual(
      findings.map((i) => [i.ruleId, i.code, i.file]),
      [["layout/unclassified", "restricted_file", moved]],
    );
    assert.match(run(1, "check"), /\[restricted_file\] \[layout\/unclassified\]/u);
    const { adoption } = JSON.parse(run(1, "check", "--ratchet", "--json"));
    assert.deepEqual(
      adoption.comparison.added.map((item) => item.issue),
      findings,
    );
    put("bretelles.config.ts", config.replace('"src/ui"', '["src/ui", "src/screens"]'));
    assert.deepEqual(
      issues(1).map((i) => [i.ruleId, i.code, i.file]),
      [["ui/no-database", "restricted_path", moved]],
    );
    put(moved, client);
    assert.deepEqual(issues(0), []);
    run(0, "check", "--ratchet");
  });

  await t.test(
    "the registry can require an explicit load before testing the built startup module",
    () => {
      const { put, issues, compile, test } = application(cwd, "startup");
      const policy = guides.operationRegistry.example.replace(
        '"@shop/operations"',
        '"src/runtime/bind.public.ts"',
      );
      const original = policy.replace('registryImport: "side-effect",', "");
      assert.notEqual(policy, original);
      const [proof] = snippets(guides.operationRegistry.markdown, "Check the built startup module");
      put("src/registration.test.ts", proof);
      put(
        "src/runtime/bind.public.ts",
        [
          "export const names:string[]=[];",
          "export function operationsFor(name:string){names.push(name);return name;}",
        ].join("\n"),
      );
      const declaration = "src/features/orders/operations.public.ts";
      const binding = 'import {operationsFor} from "../../runtime/bind.public.js";';
      put(declaration, `${binding}\nexport const orders=operationsFor("orders");`);
      function verify({ statement, verbatim, explicit, fails }) {
        put(
          "src/composition/operations.ts",
          [
            statement,
            'import {names} from "../runtime/bind.public.js";',
            "export function registered(){return names;}",
          ].join("\n"),
        );
        put("bretelles.config.ts", original);
        assert.deepEqual(issues(0), []);
        put("bretelles.config.ts", policy);
        assert.deepEqual(
          issues(explicit ? 0 : 1).map((i) => [i.ruleId, i.code]),
          explicit ? [] : [["operations/registration", "missing_registration"]],
          statement,
        );
        compile(
          "--verbatimModuleSyntax",
          String(verbatim),
          "--rootDir",
          "src",
          "--outDir",
          "dist",
          "src/registration.test.ts",
        );
        const log = test("dist/registration.test.js", fails ? 1 : 0);
        if (fails) assert.match(log, /startup registers orders once[\s\S]+deep-equal/u);
      }
      const file = '"../features/orders/operations.public.js"';
      for (const verbatim of [false, true]) {
        verify({ statement: `import ${file};`, verbatim, explicit: true, fails: false });
        verify({
          statement: `import {type orders} from ${file};`,
          verbatim,
          explicit: false,
          fails: !verbatim,
        });
      }
      verify({ statement: `await import(${file});`, verbatim: true, explicit: true, fails: false });
      verify({
        statement: `export const load=()=>import(${file});`,
        verbatim: true,
        explicit: false,
        fails: true,
      });
      // Loading the file cannot prove that its registration code ran.
      put(declaration, `${binding}\nexport const later=()=>operationsFor("orders");`);
      verify({ statement: `import ${file};`, verbatim: true, explicit: true, fails: true });
    },
  );

  await t.test(
    "a fixture detects member-level baseline regressions without writing a baseline",
    () => {
      const { put, test, root, typecheck, run } = application(cwd, "priority");
      const [config, proof] = snippets(
        guides.extend.markdown,
        "Test import priority without writing a baseline",
      );
      put("bretelles.config.ts", config);
      put("policy.test.ts", proof);
      put("src/renderer.ts", 'import {shell, ipcRenderer} from "electron";');
      typecheck("policy.test.ts");
      test("policy.test.ts");
      const explain = () => JSON.parse(run(1, "check", "--explain", "--json", "src/renderer.ts"));
      const specific = explain();
      assert.deepEqual(
        specific.coverage.map((r) => r.baselineUnit),
        ["member", "member", "import"],
      );
      assert.equal(specific.issues[0].ruleId, "app/shell");
      const broad = config.split("\n").find((line) => line.includes('"app/platform"'));
      put(
        "bretelles.config.ts",
        config.replace(broad, "").replace('      "app/shell"', `${broad}\n      "app/shell"`),
      );
      assert.equal(explain().issues[0].ruleId, "app/platform");
      assert.match(test("policy.test.ts", 1), /app\/ipc/u);
      assert.equal(existsSync(join(root, "architecture.baseline.json")), false);
    },
  );

  await t.test("the same registration in rules and a preset returns identical diagnostics", () => {
    const { put, issues } = application(cwd, "registration");
    const [registry, rules] = snippets(guides.operationRegistry.markdown);
    const compare = (status) => {
      put("bretelles.config.ts", rules);
      const expected = issues(status);
      put("bretelles.config.ts", registry);
      assert.deepEqual(issues(status), expected);
      return expected.map(({ ruleId, code }) => ruleId ?? code).toSorted();
    };
    const declaration =
      'import { operationsFor as bind } from "@shop/operations"; export const orders = bind();';
    put("src/features/orders/operations.public.ts", declaration);
    put("src/composition/operations.ts", 'import "../features/orders/operations.public.ts";');
    assert.deepEqual(compare(0), []);
    put(
      "src/composition/operations.ts",
      'export const load=()=>import("../features/orders/operations.public.ts");',
    );
    assert.deepEqual(compare(1), ["operations/registration"]);
    put("src/features/orders/other.public.ts", declaration);
    put(
      "src/composition/operations.ts",
      [
        'import type { orders } from "../features/orders/operations.public.ts";',
        'import "../features/orders/other.public.ts";',
      ].join("\n"),
    );
    assert.deepEqual(compare(1), ["operations/declaration", "operations/registration"]);
  });

  await t.test(
    "declarations catch an inferred XState actor even when the source scan is clean",
    () => {
      const { root, put, issues } = application(cwd, "workflows");
      const [config, test] = snippets(guides.workflows.markdown);
      put("bretelles.config.ts", config);
      put("workflow-api.test.ts", test);
      put(
        "src/features/orders/machine.ts",
        [
          'import {createActor,createMachine} from "xstate";',
          'const machine = createMachine({initial:"ready",states:{ready:{}}});',
          "export function start() { return createActor(machine).start(); }",
        ].join("\n"),
      );
      const verify = (result) => {
        put(
          "src/features/orders/workflow.public.ts",
          [
            'import {start} from "./machine.ts";',
            `export function open() { const actor = start(); return ${result}; }`,
          ].join("\n"),
        );
        assert.deepEqual(issues(0), []);
        return spawnSync(process.execPath, ["--test", "workflow-api.test.ts"], {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, NODE_TEST_CONTEXT: undefined },
        });
      };
      const good = verify(
        "{ ready: () => actor.getSnapshot().matches('ready'), close: () => { actor.stop() } }",
      );
      assert.equal(good.status, 0, good.stdout + good.stderr);
      const bad = verify("actor");
      assert.equal(bad.status, 1, bad.stdout + bad.stderr);
      assert.match(bad.stdout + bad.stderr, /workflow\.public\.ts .*→ xstate/u);
    },
  );
}
