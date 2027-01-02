import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { checkGuide } from "./guide.mjs";

const metrics = (deps) =>
  [
    'import React, { useEffect, useState } from "react";',
    "export function MetricsPanel({ dateRange }) {",
    "  const [metrics, setMetrics] = useState([]);",
    "  useEffect(() => {",
    "    fetchMetrics(dateRange).then(res => {",
    "      setMetrics(res.data);",
    "    });",
    `  }, [${deps}]);`,
    "  return <p>{metrics.length}</p>;",
    "}",
  ].join("\n");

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
      "xstate@5.33.4",
      "react@19.3.1",
      "react-dom@19.3.1",
      "jsdom@31.3.0",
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
  write("page.tsx", metrics("dateRange"));
  const clean = JSON.parse(check(0, "--json"));
  assert.deepEqual(clean.issues, []);
  assert.equal(clean.reviews, undefined);
  write("page.tsx", metrics("dateRange, metrics"));
  const { issues, reviews } = JSON.parse(check(0, "--json"));
  assert.deepEqual(issues, []);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].ruleId, "react/effect-cycle");
  assert.equal(reviews[0].confidence, "potential");
  const [step] = reviews[0].cycle;
  assert.deepEqual(step.effect, { hook: "useEffect", file: "page.tsx", line: 4, column: 3 });
  assert.equal(step.via[0].kind, "then");
  assert.equal(step.update.line, 6);
  assert.match(
    check(0),
    /Review: .*\[react\/effect-cycle\] Potential feedback cycle in MetricsPanel[\s\S]*metrics → useEffect at page\.tsx:4:3 → fetchMetrics.*then.* → setMetrics at page\.tsx:6:7 → metrics/,
  );
  write(
    "page.tsx",
    [
      'import * as R from "react";',
      "export function Dashboard() {",
      "  const [a, setA] = R.useState(0);",
      "  const [b, setB] = R.useState(0);",
      "  R.useEffect(() => setB(a + 1), [a]);",
      "  R.useEffect(() => setA(b + 1), [b]);",
      "  return null;",
      "}",
    ].join("\n"),
  );
  const result = check(1, "--json", "page.tsx");
  assert.equal(check(1, "--json", "page.tsx"), result);
  const [cycle] = JSON.parse(result).issues;
  assert.equal(cycle.code, "effect_cycle");
  assert.equal(cycle.confidence, "high");
  assert.deepEqual(
    cycle.cycle.map(({ state, nextState }) => [state, nextState]),
    [
      ["a", "b"],
      ["b", "a"],
    ],
  );
  assert.match(
    check(1),
    /a → useEffect at page\.tsx:5:3 → setB at page\.tsx:5:\d+ → b → useEffect at page\.tsx:6:3 → setA at page\.tsx:6:\d+ → a/,
  );
  write(
    "page.tsx",
    [
      'import * as R from "react";',
      "export function Counters() {",
      "  const [a, setA] = R.useState(0);",
      "  const [b, tick] = R.useReducer(n => n + 1, 0);",
      "  const advance = R.useCallback(() => setA(n => n + 1), []);",
      "  R.useEffect(() => tick(), [a]);",
      "  R.useEffect(() => advance(), [b, advance]);",
      "  return null;",
      "}",
    ].join("\n"),
  );
  const [mixed] = JSON.parse(check(1, "--json")).issues;
  assert.equal(mixed.cycle[0].update.reducer.line, 4);
  assert.equal(mixed.cycle[1].via[0].name, "advance");
  assert.match(
    check(1),
    /a → useEffect at page\.tsx:6:3 → tick at page\.tsx:6:\d+ → reducer at page\.tsx:4:\d+ → b → useEffect at page\.tsx:7:3 → advance at page\.tsx:7:\d+ → setA at page\.tsx:5:\d+ → a/,
  );
  write(
    "bretelles.config.ts",
    [
      ...Object.keys(manifest.exports).map((key) => `import "${key.replace(/^\./, "bretelles")}";`),
      'import { defineProject, indexLayout } from "bretelles";',
      'if (indexLayout({ files: ["src/cart/contract.ts"] }).get("src/cart/contract.ts")?.owner !== "src/cart") throw new Error("Missing layout owner");',
      'import { maxParameters } from "bretelles/signatures";',
      'import { react } from "bretelles/presets";',
      'export default defineProject({rules:[maxParameters({max:2})],presets:[react({ effects: "forbid" })]});',
    ].join("\n"),
  );
  write(
    "options.test.ts",
    [
      'import { defineProject, files, indexLayout, inspectWithStringLiterals, type Source, type StringLiteralSite } from "bretelles";',
      'const assets: (string | undefined)[] = defineProject({}).inspect({ root: "app" }).dependencies.map((edge) => edge.asset);',
      'const sites: readonly StringLiteralSite[] = inspectWithStringLiterals(defineProject({}), { from: files({ under: "app" }) }).literals;',
      "// @ts-expect-error Use a file selector to limit string collection.",
      'inspectWithStringLiterals(defineProject({}), { from: "app" });',
      'const index: ReadonlyMap<string, Source> = indexLayout({ files: ["web/start.ts"] as const, workspaces: ["web"], layout: { extend: { featuresIn: ["web"] } } });',
      "// @ts-expect-error The inventory takes literal paths, not source objects.",
      'indexLayout({ files: [{ file: "web/start.ts" }] });',
      'import { electronIpc, operationRegistry, react } from "bretelles/presets";',
      'electronIpc({ under: "src/desktop", includeInlineTypes: true });',
      'operationRegistry({ under: "src/features", target: "src/commands.ts", members: ["declare"], registry: "src/registry.ts", includeInlineTypes: true });',
      'import { noProductEffects, effectCycles } from "bretelles/react";',
      'const from = files({ under: "src" });',
      "defineProject({ rules: [noProductEffects({ from }), effectCycles()] });",
      'react({ from, effects: "forbid", detectCycles: false });',
      'react({ effects: "allow", detectCycles: from });',
      "// @ts-expect-error A selector for an import ban conflicts with explicit allow.",
      'react({ effects: "allow", from });',
      'const invalid = { effects: "ignore" } as const;',
      "// @ts-expect-error Unknown effect policies must not silently disable checks.",
      "react(invalid);",
      "// @ts-expect-error Cycle scope uses a file selector.",
      'react({ detectCycles: "warn" });',
    ].join("\n"),
  );
  execFileSync(
    join(bin, "tsc"),
    [
      "--strict",
      "--module",
      "nodenext",
      "--noEmit",
      "--types",
      "node",
      "bretelles.config.ts",
      "options.test.ts",
    ],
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
  write(
    "literals.mjs",
    [
      'import { defineProject, inspectWithStringLiterals } from "bretelles";',
      'import assert from "node:assert/strict";',
      'const {report, literals} = inspectWithStringLiterals(defineProject({}), {root: "app", scope: ["src/basket"]});',
      'assert.deepEqual(literals.map(site => site.value), ["../orders/api.public.ts"]);',
      "assert.deepEqual(report.issues, []);",
      'assert.ok(!("literals" in report));',
    ].join("\n"),
  );
  execFileSync(process.execPath, ["literals.mjs"], { cwd });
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

  await t.test("the installed preset agrees with bounded React DOM runs", () => {
    write("react-runtime.test.mjs", readFileSync(new URL("./react-runtime.mjs", import.meta.url)));
    execFileSync(process.execPath, ["react-runtime.test.mjs"], {
      cwd,
      env: { ...process.env, NODE_ENV: "development" },
      timeout: 30_000,
    });
  });

  await checkGuide(t, cwd);
});
