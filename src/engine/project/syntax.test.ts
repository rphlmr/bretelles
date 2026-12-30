import assert from "node:assert/strict";
import { test } from "node:test";

import { sameBinding } from "../../index.ts";
import { makeProject } from "../../../test/project/fixture.ts";

await test("match factories and literal references by source and exported name, even through local aliases", () => {
  using fixture = makeProject({
    "lib.ts": "export function make() {}",
    "other.ts": "export function make() {}",
    "modules/a.ts":
      'import { make as build } from "../lib.js"; export const a = build(), b = build();',
    "modules/b.ts": 'import * as builders from "../lib.js"; export const b = builders.make();',
    "modules/c.ts": 'import { make } from "../other.js"; export const c = make();',
    "modules/d.ts": 'import type { make } from "../lib.js"; export const d = make();',
    "modules-extra/e.ts": 'import { make } from "../lib.js"; export const e = make();',
    "entry.ts": [
      'import { a as first, b } from "./modules/a.js";',
      'import * as other from "./modules/b.js";',
      'export const entries = { primary: [first, b], ["other"]: [other.b] } as const satisfies Groups;',
      "export const opaque = { ...entries };",
      "export const spread = [first, ...more];",
      "export const duplicate = { a: first, a: b };",
    ].join("\n"),
  });
  const project = fixture.scan({ scope: ["entry.ts"] });
  const declarations = project.exports({
    under: "modules",
    initializedBy: { file: "lib.ts", name: "make" },
  });
  assert.deepEqual(
    declarations.map(({ file, name }) => [file, name]),
    [
      ["modules/a.ts", "a"],
      ["modules/a.ts", "b"],
      ["modules/b.ts", "b"],
    ],
  );
  const value = (name: string) => project.value({ file: "entry.ts", name });
  const entries = value("entries");
  assert.ok(entries?.kind === "object");
  const groups = [...entries.properties.values()].flatMap((item) => {
    assert.equal(item.kind, "array");
    return item.items;
  });
  assert.equal(groups.length, 3);

  for (const [index, entry] of groups.entries()) {
    assert.equal(entry.kind, "reference");
    const exported = declarations[index];
    assert.ok(exported && sameBinding(entry.binding, exported));
    assert.equal(entry.line, 3);
  }

  assert.equal(value("missing"), undefined);
  assert.equal(value("opaque")?.kind, "unknown");
  assert.equal(value("duplicate")?.kind, "unknown");
  const spread = value("spread");
  assert.ok(spread?.kind === "array" && spread.items[1]?.kind === "unknown");
});

await test("signature facts preserve caller, import origins, typed contracts and parameter decorators", () => {
  using fixture = makeProject({
    "tsconfig.json": JSON.stringify({ compilerOptions: { experimentalDecorators: true } }),
    "api.ts": [
      'import { Transform as Adapter } from "node:stream";',
      "function own(this: Service, a: A,b: B,c: C) {}",
      "const external: Input['run'] = (a,b,c) => 0;",
      "interface Handler { run: (a:A,b:B,c:C)=>void }",
      "new Adapter({ transform: (chunk,encoding,next)=>next() });",
      "listen((a,b,c)=>0);",
      "class Service { constructor(@Inject() dep:A, id:B, name:C) {} }",
    ].join("\n"),
  });
  const signatures = fixture.scan().modules.get("api.ts")?.signatures;
  assert.ok(signatures);
  const own = signatures.find((s) => s.name === "own");
  assert.equal(own?.count, 3);
  assert.deepEqual(own.parameterTypes, ["A", "B", "C"]);
  assert.equal(signatures.find((s) => s.name === "external")?.annotation?.kind, "indexed");
  assert.equal(signatures.find((s) => s.functionType)?.interfaceName, "Handler");
  assert.deepEqual(signatures.find((s) => s.name === "transform")?.options, {
    constructorName: "Transform",
    module: "node:stream",
    argument: 0,
    property: "transform",
  });
  assert.equal(signatures.find((s) => s.callback)?.line, 6);
  assert.ok(signatures.find((s) => s.name === "constructor")?.decorated);
});

await test("namespace selections retain the first member and its syntactic phase", () => {
  using fixture = makeProject({
    "api.ts": "export class Base {} export interface Row {} export const deep = { key: 1 };",
    "use.ts": [
      'import * as api from "./api.js";',
      "type Module = typeof api; type Key = typeof api.deep.key;",
      "type Row = api.Row; interface View extends api.Row {}",
      "class Table extends api.Base implements api.Row {}",
      "void typeof api.deep.key;",
      'export const table = (api as typeof api)["Base" as const];',
      "import Alias = api.Base; new Alias();",
    ].join("\n"),
    "types.ts": 'import type * as api from "./api.js"; type Row = api.Row; export type { api };',
  });
  const project = fixture.scan();
  const selections = (file: string) =>
    project.modules.get(file)?.dependencies[0]?.selections.map(({ name, phase }) => [name, phase]);
  assert.deepEqual(selections("use.ts"), [
    [null, "type"],
    ["deep", "type"],
    ["Row", "type"],
    ["Row", "type"],
    ["Base", "runtime"],
    ["Row", "type"],
    ["deep", "runtime"],
    ["Base", "runtime"],
    [null, "type"],
    ["Base", "runtime"],
  ]);
  assert.deepEqual(selections("types.ts"), [
    ["Row", "type"],
    [null, "type"],
  ]);
  assert.deepEqual(project.modules.get("use.ts")?.forwards[0]?.member, {
    name: "Base",
    phase: "runtime",
  });
});

await test("a destructuring default resolves its own binding independently of the shorthand target", () => {
  using fixture = makeProject({
    "lib.ts": "export const version = 1;",
    "a.ts": [
      'import * as fallback from "./lib.js";',
      "let value: unknown; export const local = 1;",
      "({ value = fetch } = input);",
      "({ value = local } = input);",
      "({ value = fallback } = input);",
      "function f(fetch: unknown, fallback: unknown) {",
      "  ({ value = fetch } = input); ({ value = fallback } = input);",
      "}",
    ].join("\n"),
  });
  const facts = fixture.scan().modules.get("a.ts");
  assert.ok(facts);
  assert.deepEqual(
    facts.globals.filter((g) => g.path[0] !== "input").map((g) => [g.line, ...g.path]),
    [[3, "fetch"]],
  );
  assert.equal(facts.directExports[0]?.usedLocally, true);
  assert.deepEqual(facts.dependencies[0]?.selections, [{ name: null, phase: "runtime" }]);
});

await test("large shorthand lists preserve local, namespace and unresolved symbols in source order", () => {
  const lines = Array.from(
    { length: 259 },
    (_, index) => `void { local, api, missing${index}, ordinary: other${index} };`,
  );
  using fixture = makeProject({
    "lib.ts": "export const version = 1;",
    "a.ts": [
      'import * as api from "./lib.js";',
      "export const local = 0, shadow = 1;",
      ...lines,
      "function f(shadow: number, api: unknown) { return { shadow, api }; }",
    ].join("\n"),
  });
  const facts = fixture.scan().modules.get("a.ts");
  assert.ok(facts);
  assert.deepEqual(
    facts.globals.map((g) => g.path.join(".")),
    lines.flatMap((_, i) => [`missing${i}`, `other${i}`]),
  );
  assert.deepEqual(
    facts.directExports.map(({ usedLocally }) => usedLocally),
    [true, false],
  );
  assert.deepEqual(
    facts.dependencies[0]?.selections,
    lines.map(() => ({ name: null, phase: "runtime" })),
  );
});

await test("comments, object keys and global accesses retain source locations without judging them", () => {
  using fixture = makeProject({
    "component.tsx": [
      'const text = "// in a string"; // trailing',
      "/* block *//* next */ const view = <pre>// not a comment</pre>; /* after */// last",
      "const host = globalThis;",
      "const { api: service } = host;",
      'service["read"]();',
      "function local(service: Service){ service.read() }",
      "function hoisted(){ other(); function other(){} }",
      "const options = { text, ['view']: view, [key]: 1, method(){}, ...extra };",
      "type API = typeof globalThis.api;",
      "declare const injected: Service;",
      "const pattern = /foo/// after regex",
    ].join("\n"),
  });
  const facts = fixture.scan().modules.get("component.tsx");
  assert.ok(facts);
  assert.deepEqual(
    facts.comments.map((c) => [c.line, c.kind, c.text.trim()]),
    [
      [1, "line", "trailing"],
      [2, "block", "block"],
      [2, "block", "next"],
      [2, "block", "after"],
      [2, "line", "last"],
      [11, "line", "after regex"],
    ],
  );
  assert.deepEqual(
    facts.objects[0]?.fields.map((f) => [f.kind, f.name, f.computed]),
    [
      ["shorthand", "text", false],
      ["property", "view", true],
      ["property", "key", true],
      ["method", "method", false],
      ["spread", null, false],
    ],
  );
  const access = facts.globals.map((g) => [g.line, g.kind, g.path.join(".")]);
  assert.ok(
    access.some(
      ([line, kind, path]) => line === 4 && kind === "binding" && path === "globalThis.api",
    ),
  );
  assert.ok(access.some(([line, , path]) => line === 5 && path === "globalThis.api.read"));
  assert.ok(
    access.some(
      ([line, kind, path]) => line === 10 && kind === "declaration" && path === "injected",
    ),
  );
  assert.ok(!access.some(([line]) => line === 6 || line === 7 || line === 9));
});
