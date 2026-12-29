import assert from "node:assert/strict";
import { test } from "node:test";

import { readProject } from "../index.ts";
import { defineRules, exportsUsedOnlyBy, findExclusiveConsumers, onProject } from "../plugin.ts";
import { visitPrograms } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

const by = ["tests/**", "**/*.spec.ts"];
const usage = { from: "src/**", by, except: ["src/public.ts"] };
const rules = defineRules({
  "test-only": {
    guideline: "Keep fixtures alongside tests.",
    create: exportsUsedOnlyBy(usage),
  },
});

await test("An exclusive consumer needs a named import and no production or local use of the same symbol", () => {
  using fixture = createFixture({
    files: {
      "src/registry.ts": [
        "export const active = setup();",
        "export const alternative = setup();",
        "export function shadowed() {}",
        "export function internal() {}",
        "export const shared = {};",
        "export function unused() {}",
        "export class Signed {}",
        "export function create(shadowed: number) { internal(); return {shared, shadowed}; }",
      ].join("\n"),
      "src/public.ts": "export const api = true;",
      "src/live.ts": 'export { active as current } from "./registry.js";',
      "tests/registry.ts": [
        'import { active, alternative as other, shadowed, internal, shared, type Signed } from "../src/registry.js";',
        'import { api } from "../src/public.js";',
        "other(); shadowed(); internal(); use(active,shared,api);",
      ].join("\n"),
      "src/spare.ts": "export function helper() {}",
      "src/spare.spec.ts": 'import * as other from "./spare.js"; other.helper();',
      "tests/target.ts": 'import { shadowed } from "../src/registry.js";',
      "other.ts": "export {};",
    },
  });
  const options = { root: fixture.root, importsOnly: by };
  const findings = visitPrograms(readProject(options), rules);
  assert.deepEqual(findings.map(({ at }) => `${at.file}:${at.line}`).toSorted(), [
    "src/registry.ts:2",
    "src/registry.ts:3",
    "src/spare.ts:1",
  ]);
  assert.match(
    findings.find((f) => f.at.line === 2)?.message ?? "",
    /alternative.*tests\/registry\.ts/,
  );
  const production = readProject({
    ...options,
    scope: ["src/registry.ts"],
    edits: {
      "src/live.ts": 'import * as registry from "./registry.js"; use(registry);',
    },
  });
  assert.deepEqual(visitPrograms(production, rules), []);
  const focused = readProject({ ...options, scope: ["tests/target.ts"] });
  assert.equal(focused.selected.size, 0);
  const targeted = visitPrograms(focused, rules);
  assert.deepEqual(
    targeted.map(({ at }) => [at.file, at.line]),
    [["src/registry.ts", 3]],
  );
  assert.match(targeted[0]?.message ?? "", /only by tests\/target\.ts, tests\/registry\.ts/);
  const unrelated = readProject({ ...options, scope: ["other.ts"] });
  assert.deepEqual(visitPrograms(unrelated, rules), []);
});

await test("A config consumer protects an active declaration while test-only imports stay outside ordinary checks", () => {
  using fixture = createFixture({
    from: "git",
    files: {
      "src/rules.ts": "export const used=1, orphan=2;",
      "bretelles.config.ts": 'import { used } from "./src/rules.ts"; consume(used);',
      "tests/rules.ts": 'import {used, orphan as backup} from "../src/rules.ts";',
      "tests/ignored.ts": 'import {orphan} from "../src/rules.ts";',
    },
  });
  const custom = defineRules({
    check: {
      guideline: "Wire the declaration.",
      create: onProject(function* ({ project }) {
        for (const item of findExclusiveConsumers(project, usage))
          yield { at: item, message: item.name, guideline: item.consumers[0].file };
      }),
    },
  });

  for (const from of ["git", "filesystem"] as const) {
    const options = {
      root: fixture.root,
      from,
      importsOnly: [...by, "bretelles.config.ts"],
      analyze: ["!tests/ignored.ts"],
    };
    const project = readProject(options);
    assert.deepEqual([...project.selected], ["src/rules.ts"]);
    assert.equal(project.modules.size, 1);
    assert.equal(project.imports().length, 0);
    assert.equal(project.additionalImports.length, 2);
    assert.equal(project.sources.get("tests/ignored.ts")?.importsOnly, undefined);
    assert.equal(project.sources.get("bretelles.config.ts")?.analyzed, false);
    const findings = visitPrograms(project, custom);
    assert.deepEqual(
      findings.map(({ message, guideline }) => [message, guideline]),
      [["orphan", "Wire the declaration.\ntests/rules.ts"]],
    );
    const applied = readProject({
      ...options,
      edits: { "bretelles.config.ts": 'import { used, orphan } from "./src/rules.ts";' },
    });
    assert.deepEqual(visitPrograms(applied, custom), []);
    assert.equal(
      readProject({ root: fixture.root, from }).sources.has("bretelles.config.ts"),
      false,
    );
  }
});
