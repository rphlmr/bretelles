import assert from "node:assert/strict";
import { test } from "node:test";
import { defineRules, firstMatchingImport, publicEntries } from "../plugin.ts";
import { visitFixture } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

const groupBy = ["src/*", "src/*/history"];
const entries = "**/*.api.{ts,tsx}";
const rules = firstMatchingImport(
  defineRules({
    public: {
      guideline: "Keep private helpers behind the public API.",
      create: publicEntries({ groupBy, entries }),
    },
  }),
);

await test("An inbound scan points at the unique public caller that imports the same binding", () => {
  const privateFile = "src/catalog/details/price.ts";
  const cart = "src/cart/item.ts";
  using fixture = createFixture({
    files: {
      [privateFile]: "export function price() {} export type Key=string; export const tax=0;",
      "src/catalog/price.api.tsx":
        'import {price as raw} from "./details/price.js"; export function total() { return raw(); }',
      "src/catalog/vat.api.ts":
        'import {tax} from "./details/price.js"; export function vat() {return tax;}',
      "src/catalog/forward.api.ts": 'export {price} from "./details/price.js";',
      "src/catalog/alias.api.ts":
        'import {price} from "./details/price.js"; export const forwarded=price; export const tag=1;',
      "src/catalog/barrel.api.ts": 'import {price} from "./details/price.js"; export { price };',
      "src/catalog/history/read.ts": 'export type {Key} from "../details/price.js";',
      "src/catalog/private.ts": 'import "./details/price.js";',
      [cart]: 'import {price as unit} from "../catalog/details/price.js";',
      "script.ts": 'import "./src/catalog/price.api.js"; import("unresolved");',
    },
  });
  const options = { root: fixture.root, scope: [privateFile] };
  const findings = visitFixture(rules, options);
  assert.deepEqual(findings.map((f) => f.at.file).toSorted(), [
    cart,
    "src/catalog/history/read.ts",
  ]);
  const item = findings.find((f) => f.at.file === cart);
  assert.equal(
    item?.guideline,
    "Keep private helpers behind the public API.\nInspect src/catalog/price.api.tsx:1. This entry imports price. It declares total.",
  );
  assert.match(
    findings.find((f) => f !== item)?.guideline ?? "",
    /Keep src\/catalog\/details\/price.ts private/,
  );
  const fixed = visitFixture(rules, {
    ...options,
    scope: [cart],
    edits: { [cart]: 'import {total} from "../catalog/price.api.js";' },
  });
  assert.deepEqual(fixed, []);
});

await test("Ambiguous, missing and opaque entry hints never invent a replacement", () => {
  using fixture = createFixture({
    files: {
      "src/accounts/private.ts": "export const read=1; export interface Input {}",
      "src/accounts/left.api.ts":
        'import {read} from "./private.js"; export function left(){return read}',
      "src/accounts/right.api.ts":
        'import {read} from "./private.js"; export function right(){return read}',
      "src/accounts/ignore.api.ts":
        'import {Input} from "./private.js"; export const runtime = Input;',
      "src/accounts/types.api.ts":
        'import type {Input} from "./private.js"; export interface Form extends Input {}',
      "outside.ts": [
        'import {read} from "./src/accounts/private.js";',
        'export * from "./src/accounts/private.js";',
        'type T=import("./src/accounts/private.js").Input;',
        'import("outside");',
      ].join("\n"),
    },
  });
  const findings = visitFixture(rules, { root: fixture.root });
  assert.deepEqual(
    findings.map((f) => f.at.line),
    [1, 2, 3],
  );

  for (const finding of findings.slice(0, 2))
    assert.doesNotMatch(finding.guideline ?? "", /Inspect|\.api\.ts/);

  assert.match(findings[2]?.guideline ?? "", /types\.api\.ts:1.*imports type Input.*declares Form/);
});

await test("An exception applies only to a resolved crossing, and cannot silently accept a promise", () => {
  using fixture = createFixture({
    files: {
      "src/b/value.ts": "export const x=1;",
      "src/b/internal.ts": 'import "./value.js";',
      "src/b/start.api.ts": "export const b=2;",
      "entry.ts": 'import "./src/b/value.js"; import "./src/b/start.api.js"; import "outside";',
    },
  });
  const visits: string[] = [];
  const allowed = defineRules({
    allow: {
      guideline: "Use the public API.",
      create: publicEntries({
        groupBy,
        entries,
        except: ({ from, to }) => {
          visits.push(to.file);
          return from.file === "entry.ts";
        },
      }),
    },
  });
  assert.deepEqual(visitFixture(allowed, { root: fixture.root }), []);
  assert.deepEqual(visits, ["src/b/value.ts"]);
  const broken = defineRules({
    allow: {
      guideline: "Use the public API.",
      // @ts-expect-error An async result must never authorize a private import.
      create: publicEntries({ groupBy, entries, except: () => Promise.resolve(false) }),
    },
  });
  assert.throws(() => visitFixture(broken, { root: fixture.root }), /boolean/);
  assert.throws(() => publicEntries({ groupBy, entries: [] }));
  assert.throws(() => publicEntries({ groupBy: "../shared/*", entries }));
});

await test("Owner callbacks see the full project and cannot turn an invalid return value into a group", () => {
  using fixture = createFixture({
    files: {
      "pkg/api.ts": "export const key=1;",
      "pkg/test.api.ts": 'import {key} from "./api.js"; export const alias=()=>key;',
      "other.ts": 'import {key} from "./pkg/api.js";',
    },
  });
  const boundary = defineRules({
    entry: {
      guideline: "Use the public API.",
      create: publicEntries({
        groupBy: (file, project) =>
          project.sources.has("pkg/test.api.ts") && file.startsWith("pkg/") ? "pkg" : undefined,
        entries,
      }),
    },
  });
  const result = visitFixture(boundary, {
    importsOnly: ["pkg/test.api.ts"],
    root: fixture.root,
    scope: ["other.ts"],
  });
  assert.equal(result.length, 1);
  assert.doesNotMatch(result[0]?.guideline ?? "", /test\.api/);
  const broken = defineRules({
    entry: {
      guideline: "Use the public API.",
      // @ts-expect-error Async results cannot serve as group keys.
      create: publicEntries({ groupBy: () => Promise.resolve("same"), entries }),
    },
  });
  assert.throws(() => visitFixture(broken, { root: fixture.root }), /owner name/);
});
