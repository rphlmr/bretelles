import assert from "node:assert/strict";
import { test } from "node:test";

import { defineRules, missingImports, referencedOnce } from "../plugin.ts";
import { visitFixture } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

const createdBy = { file: "factory.ts", name: "create" };
const source = "widgets/menu.ts";
const registry = "main.ts";
const imports = 'import {tools, more as extra} from "./widgets/menu.js";\n';
const files = {
  "factory.ts": "export const create = () => ({});",
  [source]:
    'import {create as make} from "../factory.js"; export const tools = make(), more = make();',
  [registry]: `${imports}export const slots = {main:[tools], other:[extra]};`,
};
const base = { from: "widgets/**", createdBy, in: { file: registry, name: "slots" } };
const config = {
  rules: defineRules({
    list: { guideline: "List each widget once.", rule: referencedOnce(base) },
  }),
};

await test("An import or an unrelated use cannot register both exports of one module", () => {
  using app = createFixture({ files });
  assert.deepEqual(visitFixture(config.rules, { root: app.root }), []);
  const edits = { [registry]: `${imports}export const slots = {main:[tools,tools]}; void extra;` };

  for (const file of [source, registry, "factory.ts"]) {
    const findings = visitFixture(config.rules, { root: app.root, edits, scope: [file] });
    assert.deepEqual(
      findings.map((f) => [f.at.file, f.message]),
      [
        [registry, "tools occurs 2 times in slots."],
        [source, "more occurs 0 times in slots."],
      ],
    );
    assert.equal(findings[1]?.guideline, "List each widget once.\nAdd more to slots in main.ts.");
  }

  const unknown = visitFixture(config.rules, {
    root: app.root,
    edits: { [registry]: `${imports}export const slots = [...items];` },
  });
  assert.match(unknown[0]?.message ?? "", /Cannot verify slots/);
  const missing = visitFixture(config.rules, { root: app.root, files: ["factory.ts", source] });
  assert.equal(missing[0]?.at.file, source);
  assert.throws(
    () =>
      visitFixture(config.rules, {
        root: app.root,
        edits: { "factory.ts": "export const renamed = () => ({});" },
      }),
    /factory export "create"/,
  );
});

await test("Only calls on the named chain count and computed arguments stay unknown", () => {
  using app = createFixture({ files });
  const rules = defineRules({
    chain: {
      guideline: "Register each export exactly once.",
      rule: referencedOnce({ ...base, in: { file: registry, name: "ui", method: "add" } }),
    },
  });
  const inspectChain = (chain: string) =>
    visitFixture(rules, {
      root: app.root,
      edits: {
        [registry]: `${imports}const other = app.add(extra); const ui = app.add(tools).setup()${chain};`,
      },
    });
  assert.deepEqual(inspectChain(".add(extra)"), []);
  assert.match(inspectChain("")[0]?.message ?? "", /more occurs 0 times/);
  assert.equal(inspectChain(".add(extra).add(extra)")[0]?.at.file, registry);
  assert.match(inspectChain(".add(resolve())")[0]?.message ?? "", /Cannot verify ui.add/);
});

await test("an indexed private workspace path keeps factory and registry identity for both forms of import", () => {
  const entry = "packages/cart/entry.ts";
  const factory = "packages/db/private.ts";
  const options = {
    from: "packages/cart/**",
    createdBy: { file: factory, name: "page" },
    in: { file: registry, name: "pages" },
  };
  using app = createFixture({
    files: {
      "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
      "packages/cart/package.json": JSON.stringify({
        name: "@acme/cart",
        exports: { ".": "./index.ts" },
      }),
      "packages/db/package.json": JSON.stringify({
        name: "@acme/db",
        exports: { ".": "./index.ts" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "bundler",
          paths: {
            "@acme/db/*": ["./packages/db/*"],
            "@acme/cart/*": ["./packages/cart/*"],
          },
        },
      }),
      [factory]: "export function page() {}",
      [entry]: 'import {page as make} from "@acme/db/private"; export const cart=make();',
      [registry]: "export const pages=[];",
    },
  });
  const rules = defineRules({
    registered: { guideline: "Register every page.", rule: referencedOnce(options) },
    imported: {
      guideline: "Import every page.",
      rule: missingImports(
        {
          from: registry,
          phase: "runtime",
          matching: { specifier: "@acme/db/private" },
        },
        () => "Import required.",
      ),
    },
  });

  for (const file of [entry, registry]) {
    const found = visitFixture(rules, { root: app.root, scope: [file] });
    assert.deepEqual(found.map((f) => f.rule).toSorted(), ["imported", "registered"]);
  }

  const edits = {
    [entry]: 'import * as db from "@acme/db/private"; export const cart=db.page();',
    [registry]: 'import * as catalog from "@acme/cart/entry"; export const pages=[catalog.cart];',
  };
  assert.deepEqual(visitFixture(rules, { root: app.root, edits }), []);
  const empty = { ...edits, [registry]: 'import "@acme/cart/entry"; export const pages=[];' };
  assert.deepEqual(
    visitFixture(rules, { root: app.root, edits: empty }).map((f) => f.rule),
    ["registered"],
  );
});
