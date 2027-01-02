import assert from "node:assert/strict";
import { test } from "node:test";
import { readImportSpecifiers } from "./index.ts";
await test("literal inventories recognize renamed Node loaders without inferring local functions", () => {
  const text = [
    'import {createRequire} from "module";',
    "const load = createRequire(import.meta.url);",
    'load("driver"); createRequire(import.meta.url)("tools");',
    'const read = load; read("also-driver");',
    'function run(load: (name:string) => void) {load("ignored");}',
  ].join("\n");
  assert.deepEqual(
    readImportSpecifiers([{ file: "entry.mts", text }]).map((site) => site.specifier),
    ["module", "driver", "tools", "also-driver"],
  );
});

await test("recognizes wrapped literal loader arguments without evaluating expressions", () => {
  const text = [
    'import(("first"));',
    'require("second" as const);',
    "import(`third` satisfies string);",
    'require("prefix" + id);',
    "import(name);",
  ].join("\n");
  assert.deepEqual(
    readImportSpecifiers([{ file: "entry.ts", text }]).map(({ specifier }) => specifier),
    ["first", "second", "third"],
  );
});

await test("records require on the CommonJS module that owns the exports", () => {
  const text = 'module.exports = () => module.require("driver")();';
  assert.deepEqual(
    readImportSpecifiers([{ file: "entry.cjs", text }]).map((site) => site.specifier),
    ["driver"],
  );
});

await test("inspect literal sites including tests and declarations without resolving imports", () => {
  const files = [
    {
      file: "view.test.tsx",
      text: 'import type { A } from "a";\nexport { b } from "b";\nconst c = import("c"); require("d");\n// require("comment")\nconst label = "import(x)"; import(computed);',
    },
    { file: "model.d.ts", text: 'type T = import("e").T;' },
    { file: "local.js", text: 'function run(require){require("local");}' },
  ];
  assert.deepEqual(
    readImportSpecifiers(files).map(({ file, line, specifier }) => [file, line, specifier]),
    [
      ["view.test.tsx", 1, "a"],
      ["view.test.tsx", 2, "b"],
      ["view.test.tsx", 3, "c"],
      ["view.test.tsx", 3, "d"],
      ["model.d.ts", 1, "e"],
    ],
  );
  assert.throws(() => readImportSpecifiers([{ file: "broken.ts", text: "const =" }]), /broken.ts/);
  assert.throws(() => readImportSpecifiers([...files, ...files]), /unique/);
  assert.deepEqual(readImportSpecifiers([]), []);
});
