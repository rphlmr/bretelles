import assert from "node:assert/strict";
import { test } from "node:test";

import { defineProject } from "./index.ts";
import { maxParameters, namedOptions } from "./signatures.ts";
import { createFixture } from "./testing.ts";

await test("named options check optional TypeScript inputs without changing ordinary signatures", () => {
  using fixture = createFixture({
    files: {
      "src/item/options.ts": "export interface Options { dryRun?: boolean }",
      "src/item/save.ts": [
        'import type { Options } from "./options.js";',
        "export function save(id: string, dryRun?: boolean) {}",
        "export function list(limit = 20) {}",
        "export const publish = (options?: Options) => options?.dryRun;",
        "export function remove({dryRun = true}: Options = {}) {}",
        "export function read(id: string, opts: Options = {}) {}",
        "export function locate(id: string, force: boolean | undefined) {}",
        "export function send(...messages: string[]) {}",
        "export function copy(this: Options, force?: boolean) {}",
        "type Flag = boolean;",
        "export type Post = (id: string, options?: Flag) => void;",
        "export interface Reader { read(ids?: readonly string[]): void; }",
        "export const visit = (done?: () => void) => done?.();",
        "export function find(limit = 1, query: string) {}",
      ].join("\n"),
      "src/item/page.tsx": "export function page(size?: number) {}",
      "src/item/legacy.js": "export function load(limit = 10) {}",
    },
  });
  const input = { root: fixture.root };
  assert.deepEqual(defineProject({ rules: [maxParameters({ max: 2 })] }).inspect(input).issues, []);
  const project = defineProject({ rules: [namedOptions()] });
  const result = project.discover(input);
  assert.deepEqual(
    result.report.issues.map(({ file, line, code }) => [file, line, code]),
    [
      ["src/item/page.tsx", 1, "named_options"],
      ...[2, 3, 9, 11, 12, 13].map((line) => ["src/item/save.ts", line, "named_options"]),
    ],
  );
  assert.equal(result.coding.namedOptions, 3);
  assert.match(result.report.issues[1]?.message ?? "", /dryRun.*options object/);
  assert.ok(result.baseline.entries.every((entry) => "subject" in entry && entry.subject));
});

await test("optional handles, class instances and collections are positional even when they have properties", () => {
  using fixture = createFixture({
    files: {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, lib: ["ES2024", "DOM"] },
      }),
      "src/run.ts": [
        "class Job { id = 1; }",
        "export function run(signal?: AbortSignal) {}",
        "export function resume(job?: Job) {}",
        "export function retry(delays?: Map<string, number>) {}",
        "export function stop(options?: { signal?: AbortSignal; onStop?: () => void }) {}",
        "export type Retry = (params?: { delay: number } | { at: Date }) => void;",
        "export interface Requests { load(query?: string | { limit: number }): void }",
        "class Token<T> { value!: T }",
        "export function use(token?: Token<string>) {}",
        "export function page<T extends { limit: number }>(options?: T) {}",
        "export function arbitrary<T>(input?: T) {}",
      ].join("\n"),
    },
  });
  const project = defineProject({ rules: [namedOptions()] });
  const result = project.inspect({ root: fixture.root });
  assert.deepEqual(
    result.issues.map(({ line }) => line),
    [2, 3, 4, 7, 9, 11],
  );
});

await test("external signatures stay reviewable and one signature gets one actionable finding", () => {
  using fixture = createFixture({
    files: {
      "src/load.ts": [
        "interface Endpoints { get(id: string, next?: string): void }",
        "declare function attach(cb: (force: boolean) => void): void;",
        "attach((force = false) => {});",
        "export function send(id: string, path: string, token?: string) {}",
        "export function load(id: string, next?: string) {}",
      ].join("\n"),
    },
  });
  const project = defineProject({
    rules: [
      maxParameters({ max: 2, reviewInterface: (name) => name === "Endpoints" }),
      namedOptions(),
    ],
  });
  const report = project.inspect({ root: fixture.root });
  assert.deepEqual(
    report.reviews.map(({ line, code }) => [line, code]),
    [
      [1, "named_options"],
      [3, "named_options"],
    ],
  );
  assert.deepEqual(
    report.issues.map(({ line, code }) => [line, code]),
    [
      [4, "max_parameters"],
      [5, "named_options"],
    ],
  );
});
