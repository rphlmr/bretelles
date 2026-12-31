import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

function snippets(text) {
  return Array.from(text.matchAll(/```tsx?\n([\s\S]+?)```/gu), (match) => match[1]);
}

test("an installed project uses the public API and CLI without a linter", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "bretelles-app-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const [archive] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", cwd], {
      encoding: "utf8",
    }),
  );
  const write = (file, text) => writeFileSync(join(cwd, file), text);
  write("package.json", '{"private":true,"type":"module"}');
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  execFileSync(
    "npm",
    [
      "install",
      "--prefer-offline",
      "--ignore-scripts",
      "--no-fund",
      "--no-audit",
      `./${archive.filename}`,
      `@types/node@${manifest.devDependencies["@types/node"]}`,
    ],
    { cwd },
  );
  const bin = join(cwd, "node_modules/.bin");
  const check = (status, ...args) => {
    const run = spawnSync(join(bin, "bretelles"), ["check", ...args], { cwd, encoding: "utf8" });
    assert.equal(run.status, status, run.stdout + run.stderr);
    return run.stdout;
  };
  assert.match(check(0, "--help"), /bretelles.config.ts/);
  check(2);
  const init = () =>
    spawnSync(join(bin, "bretelles"), ["init", "--react"], { cwd, encoding: "utf8" });
  assert.equal(init().status, 0);
  assert.equal(init().status, 2);
  write("page.tsx", 'import { useEffect } from "react";');
  assert.equal(JSON.parse(check(1, "--json")).issues[0].ruleId, "react/no-product-effects");
  write(
    "bretelles.config.ts",
    [
      ...Object.keys(manifest.exports).map((key) => `import "${key.replace(/^\./, "bretelles")}";`),
      'import { defineProject } from "bretelles";',
      'import { maxParameters } from "bretelles/signatures";',
      'import { react } from "bretelles/presets";',
      "export default defineProject({rules:[maxParameters({max:2})],presets:[react()]});",
    ].join("\n"),
  );
  execFileSync(
    join(bin, "tsc"),
    ["--strict", "--module", "nodenext", "--noEmit", "--types", "node", "bretelles.config.ts"],
    { cwd },
  );
  mkdirSync(join(cwd, "app/src/orders"), { recursive: true });
  mkdirSync(join(cwd, "app/src/basket"));
  write("app/bretelles.config.ts", 'throw Error("untrusted policy");');
  write("app/src/orders/service.ts", "export const save=()=>1;");
  write(
    "app/src/orders/api.public.ts",
    'import {save} from "./service.ts"; export const submit=()=>save();',
  );
  write("app/src/basket/page.ts", 'import {submit} from "../orders/api.public.ts"; submit();');
  const scan = (status, ...args) => JSON.parse(check(status, "--root", "app", "--json", ...args));
  assert.deepEqual(scan(0).issues, []);
  write(
    "app/src/basket/page.ts",
    'import {save} from "../orders/service.ts";\n// oxlint-disable-next-line\nexport function submit(a,b,c){save()}\nimport {useEffect} from "react";',
  );
  assert.deepEqual(
    scan(1)
      .issues.map((i) => i.code)
      .toSorted(),
    ["lint_disable", "max_parameters", "private_import", "restricted_import"],
  );
  assert.ok(scan(1, "src/orders/service.ts").issues.some((i) => i.code === "private_import"));

  await t.test("the shipped starter and documentation work in a new ESM project", () => {
    const root = join(cwd, "headless");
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
    const doc = (file) => readFileSync(join(cwd, "node_modules/bretelles", file), "utf8");
    put("package.json", '{"private":true,"type":"module"}');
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
      execFileSync(process.execPath, ["src/cli/quote.ts"], { cwd: root, encoding: "utf8" }).trim(),
      "2400",
    );
    const [hosts, registry, rules, layers, portable] = snippets(doc("PRESETS.md"));
    const examples = { hosts, registry, rules, layers, portable };
    const configs = Object.entries(examples).map(([name, text]) => {
      const file = `policies/${name}.ts`;
      put(file, text);
      return file;
    });
    execFileSync(
      join(bin, "tsc"),
      ["--strict", "--module", "nodenext", "--noEmit", "--types", "node", config, ...configs],
      { cwd: root },
    );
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
    put("src/renderer/quote.tsx", 'import { useEffect } from "react";');
    assert.deepEqual(
      issues(1)
        .map((item) => item.ruleId ?? item.code)
        .toSorted(),
      [
        "named_options",
        "private_import",
        "react/no-product-effects",
        "restricted_jsx",
        "workflow/api",
        "workflow/effects",
      ],
    );
    put("bretelles.config.ts", hosts);
    put("src/cli/quote.ts", 'import "../renderer/view.public.ts";');
    put("src/renderer/view.public.ts", "export const title = 'Quote';");
    assert.ok(issues(1).some((item) => item.ruleId === "hosts/renderer"));

    // Both documented forms must see the same missing registration and location error.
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
});
