import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import config, { bretelles } from "../../oxlint.config.ts";
import { runLint } from "../../src/testing.ts";

const [lint] = bretelles.linters;
const pluginRules = Object.fromEntries(
  Object.entries(config.rules).filter(([id]) => id.startsWith("bretelles/")),
);
const entry = "src/adapters/sample.ts";
const unit = "src/adapters/sample.test.ts";
const integration = "test/integration/sample.test.mjs";
const adapter = {
  [entry]: 'import type {Options} from "eslint"; import "../linters/report.public.ts";',
  [unit]: 'import "./sample.ts";',
  [integration]: 'import "node:test";',
  "src/linters/report.public.ts": "export {};",
};

// Use the project's real plugin and severities. Leave unrelated style rules out of these fixtures.
function check(files: Record<string, string>, scope: string[] = []) {
  return runLint(lint, {
    dependencies: ["oxlint"],
    scope,
    files: {
      ".oxlintrc.json": JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [join(import.meta.dirname, "../index.ts")],
        rules: pluginRules,
      }),
      ...files,
    },
  });
}

await test("native rules accept public entries, production consumers, named parameters and independent adapters", () => {
  const result = check({
    ...adapter,
    "src/feature/private.ts": "export type Item = string;",
    "src/feature/read.public.ts":
      'import type {Item} from "./private.ts"; export function read(): Item { return "item"; }',
    "src/other/view.ts": 'import {read} from "../feature/read.public.ts"; read();',
    "src/index.ts": 'export type {Item} from "./feature/private.ts";',
    "src/reader.ts": "export function read() {}",
    "src/reader.test.ts": 'import {read} from "./reader.ts";',
    "src/load.ts": 'import {read} from "./reader.ts";',
    "src/files.ts": "export function directories() {}",
    "src/files.test.ts": 'import {directories} from "./files.ts";',
    "src/adapters/bun.ts": "export function bun() {}",
    "src/adapters/bun.test.ts": 'import {bun} from "./bun.ts";',
    "test/integration/bun.test.mjs": "export {};",
    "task.ts": "export function handle({a,b,c}) {}",
  });
  assert.deepEqual(result.findings, []);
  assert.equal(result.failed, false);
});

await test("Oxlint owns every blocking convention and reports each actual violation once", () => {
  const result = check({
    ...adapter,
    [entry]: 'import "eslint";\nimport "../mock.test.ts";',
    "src/mock.test.ts": "export {};",
    "src/adapters/missing.ts": "export {};",
    "src/service.ts": 'import type {X} from "./adapters/sample.ts";',
    "src/feature/private.ts": "export type Item = string; export const key = 1;",
    "src/other/view.ts": 'import type {Item} from "../feature/private.ts";',
    "src/other/api.public.ts": 'export {key} from "../feature/private.ts";',
    "src/fake.ts": "export function fake() {}",
    "src/fake.test.ts": 'import {fake} from "./fake.ts";',
    "task.ts": "export function handle(a,b,c) {}",
    "a.ts": 'import type {B} from "./b.ts";',
    "b.ts": 'import type {A} from "./a.ts";',
  });
  assert.equal(result.failed, true);
  assert.deepEqual(
    result.findings
      .map(({ rule, at, severity }) => [rule, at.file, at.line, severity])
      .toSorted((a, b) => a.join().localeCompare(b.join())),
    [
      ["bretelles/adapter-tests", "src/adapters/missing.ts", 1, "error"],
      ["bretelles/adapter-tests", "src/adapters/missing.ts", 1, "error"],
      ["bretelles/adapter-boundaries", entry, 1, "error"],
      ["bretelles/adapter-boundaries", entry, 2, "error"],
      ["bretelles/adapter-boundaries", "src/service.ts", 1, "error"],
      ["bretelles/private-module-file", "src/other/view.ts", 1, "error"],
      ["bretelles/private-module-file", "src/other/api.public.ts", 1, "error"],
      ["bretelles/no-test-only-exports", "src/fake.ts", 1, "error"],
      ["bretelles/named-parameters", "task.ts", 1, "error"],
      ["bretelles/no-cycles", "a.ts", 1, "error"],
    ].toSorted((a, b) => a.join().localeCompare(b.join())),
  );
  assert.deepEqual(
    result.findings
      .filter(({ rule }) => rule === "bretelles/adapter-tests")
      .map(({ message }) => message)
      .toSorted(),
    ["Missing src/adapters/missing.test.ts.", "Missing test/integration/missing.test.mjs."],
  );
  assert.match(
    result.findings.find(({ at }) => at.file === entry && at.line === 2)?.guideline ?? "",
    /Move reusable code/,
  );
});

await test("a callback signature stays a review even when the project rejects other warnings", () => {
  const result = check({ "task.ts": "items.map((value,index,all)=>value);" });
  assert.equal(result.failed, false);
  assert.equal(result.findings.length, 1);
  const [signature] = result.findings;
  assert.equal(signature?.rule, "bretelles/review-external-signature");
  assert.equal(signature?.severity, "warning");
  assert.equal(signature?.review, true);
  assert.match(signature?.guideline ?? "", /named properties.*\nCheck the caller/);
});

await test("targeting one adapter checks incoming edges without running unrelated adapter checks", () => {
  const caller = "src/adapters/other.ts";
  const result = check({ ...adapter, [caller]: 'import "./sample.ts";' }, [entry]);
  assert.deepEqual(
    result.findings.map(({ rule, at }) => [rule, at.file]),
    [["bretelles/adapter-boundaries", caller]],
  );
});

await test("targeting only a test checks its production export in the declaring module", () => {
  const source = "src/fake.ts";
  const caller = "src/fake.test.ts";
  const result = check(
    { [source]: "export function fake() {}", [caller]: 'import {fake} from "./fake.ts";' },
    [caller],
  );
  assert.deepEqual(
    result.findings.map(({ rule, at }) => [rule, at.file]),
    [["bretelles/no-test-only-exports", source]],
  );
});
