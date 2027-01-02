import assert from "node:assert/strict";
import { test } from "node:test";

import { makeProject } from "../../test/project/fixture.ts";
import { defineProject, files, inspectWithStringLiterals } from "../index.ts";

await test("literal collection uses selected implementations in the same project inspection", () => {
  using app = makeProject({
    "src/view/page.tsx": [
      '// translate("old")',
      'translate("cart\\u002etitle");',
      "const name = `static`;",
      "const item = `cart.${id}.label`;",
      'const tags = [("ready"), `kind_${id}`, get("nested")];',
      'const view = <Text label="header" />;',
    ].join("\n"),
    "src/view/page.test.tsx": 'translate("only-in-test");',
    "src/view/other.ts": 'translate("outside-scope");',
    "src/cart/item.ts": 'import "../view/page.js"; translate("outside-selector");',
  });
  let calls = 0;
  const project = defineProject({
    rules: () => {
      calls++;
      return [];
    },
  });
  const options = { root: app.root, scope: ["src/view/page.tsx", "src/cart"] };
  const { report, literals } = inspectWithStringLiterals(project, {
    ...options,
    from: files({ under: "src/view" }),
  });
  assert.equal(calls, 1);
  assert.deepEqual(report, project.inspect(options));
  assert.equal(report.dependencies.length, 1);
  assert.ok(literals.every(({ file }) => file === "src/view/page.tsx"));
  assert.deepEqual(
    literals.map(({ line, column, kind, value, arrayElement }) => [
      line,
      column,
      kind,
      value,
      arrayElement,
    ]),
    [
      [2, 11, "string", "cart.title", false],
      [3, 14, "string", "static", false],
      [4, 14, "template-prefix", "cart.", false],
      [5, 16, "string", "ready", true],
      [5, 26, "template-prefix", "kind_", true],
      [5, 44, "string", "nested", false],
      [6, 26, "string", "header", false],
    ],
  );
  const next = inspectWithStringLiterals(project, { root: app.root, scope: ["src/view/other.ts"] });
  assert.deepEqual(
    next.literals.map(({ value }) => value),
    ["outside-scope"],
  );
  assert.ok(!("literals" in next.report));
});

await test("literal selection validates selectors and preserves scope failures", () => {
  using app = makeProject({ "src/page.ts": 'render("title");' });
  const project = defineProject({});
  const root = app.root;
  assert.throws(() => inspectWithStringLiterals(project, { root, scope: ["missing"] }), /matched/);
  // @ts-expect-error Truthy non-booleans cannot select files.
  assert.throws(() => inspectWithStringLiterals(project, { root, from: () => "yes" }), /boolean/);
  // @ts-expect-error JavaScript callers must supply a selector.
  assert.throws(() => inspectWithStringLiterals(project, { root, from: 1 }), /selector/);
  // @ts-expect-error Preserve strict scan option validation.
  assert.throws(() => inspectWithStringLiterals(project, { root, typo: true }), /typo/);
});
