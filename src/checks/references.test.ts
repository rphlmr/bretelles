import assert from "node:assert/strict";
import { test } from "node:test";

import { defineRules, referencedOnce } from "../plugin.ts";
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
    list: { guideline: "List each widget once.", create: referencedOnce(base) },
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
      create: referencedOnce({ ...base, in: { file: registry, name: "ui", method: "add" } }),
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
