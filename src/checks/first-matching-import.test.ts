import assert from "node:assert/strict";
import { test } from "node:test";

import { readProject } from "../index.ts";
import {
  defineRule,
  defineRules,
  firstMatchingImport,
  importsFrom,
  noImports,
  onFile,
  onlyImportedBy,
} from "../plugin.ts";
import { visitPrograms } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

await test("An ordered group chooses one correction per incoming import and honors the active rules of each check", () => {
  using fixture = createFixture({
    files: {
      "core.ts": "export const build=1; export type Port=boolean;",
      "ui/view.ts": [
        'import {build as create} from "../core.js";',
        'import type { Port } from "../core.js";',
        'import "unrelated";',
      ].join("\n"),
      "server/app.ts": 'import { build } from "../core.js";',
    },
  });
  const project = readProject({ root: fixture.root, scope: ["core.ts"] });
  let visits = 0;
  let fallbacks = 0;
  const fromView = importsFrom("ui/**");
  const views = defineRules({
    factory: {
      guideline: "Use the configured factory.",
      create: fromView(({ importsRuntime }) => importsRuntime("core.ts", "build")),
    },
    private: {
      guideline: "Import the public API.",
      create: fromView(({ from, to }) => {
        fallbacks++;
        return `${from.file} reaches ${to?.file}`;
      }),
    },
  });
  const rules = firstMatchingImport([views], {
    include: () => {
      visits++;
      return true;
    },
  });
  const findings = visitPrograms(project, rules);
  assert.deepEqual(
    findings.map(({ rule, at }) => [rule, at.line]),
    [
      ["factory", 1],
      ["private", 2],
    ],
  );
  assert.equal(findings[0]?.message, 'Imports "../core.js".');
  assert.equal(findings[0]?.guideline, "Use the configured factory.");
  assert.equal(findings[1]?.message, "ui/view.ts reaches core.ts");
  assert.equal(visits, 3);
  assert.equal(fallbacks, 1);

  const fallback = rules.filter((rule) => rule.name === "private");
  assert.deepEqual(
    visitPrograms(project, fallback).map(({ rule }) => rule),
    ["private", "private"],
  );
  assert.deepEqual(visitPrograms(project, rules), findings);

  const unrelated = defineRule({
    name: "independent",
    guideline: "Keep it private.",
    create: onlyImportedBy("core.ts", "server/app.ts"),
  });
  assert.equal(visitPrograms(project, [...rules, unrelated]).length, 4);

  const incompatible = defineRule({
    name: "other",
    guideline: "Check the file.",
    create: onFile(() => undefined),
  });
  assert.throws(() => firstMatchingImport([incompatible]), /indexed import helper/);
});

function asyncResult() {
  return Promise.resolve(false);
}

await test("A promise returned by an untyped filter cannot turn a skipped import into a finding", () => {
  using fixture = createFixture({ files: { "page.ts": 'import "api";' } });
  const project = readProject({ root: fixture.root });
  const rules = defineRules({
    ports: { guideline: "Use a port.", create: noImports(() => true) },
  });
  // @ts-expect-error A function can return a promise without an async declaration.
  const include = firstMatchingImport([rules], { include: asyncResult });
  assert.throws(() => visitPrograms(project, include), /boolean/);
  const invalid = defineRules({
    // @ts-expect-error JavaScript callers have no type check for the predicate result.
    ports: { guideline: "Use the port.", create: noImports(asyncResult) },
  });
  assert.throws(
    () => visitPrograms(project, firstMatchingImport([invalid])),
    /non-empty diagnostic/,
  );
});
