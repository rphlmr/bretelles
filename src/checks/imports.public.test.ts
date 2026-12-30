import assert from "node:assert/strict";
import { test } from "node:test";

import {
  defineRules,
  firstMatchingImport,
  importsAcross,
  noImports,
  noRuntimeImport,
  onlyImportedBy,
  onlyImports,
} from "../plugin.ts";
import { visitFixture } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

await test("A target-only scan reports inbound type queries and forwards, respecting the allowed importer", () => {
  using app = createFixture({
    files: {
      "src/host.ts": "export type Host = string; export const secret=1;",
      "src/main.ts": 'import "./host.js";',
      "src/page.ts":
        'export type Kind = import("./host.js").Host;\nexport {secret} from "./host.js";',
      "src/page.test.ts": 'import "./host.js";',
    },
  });
  const rules = defineRules({
    host: {
      guideline: "Use the public API.",
      rule: onlyImportedBy("src/host.ts", "src/main.ts"),
    },
  });
  const findings = visitFixture(rules, {
    analyze: ["!**/*.test.ts"],
    root: app.root,
    scope: ["src/host.ts"],
  });
  assert.deepEqual(
    findings.map((f) => [f.at.file, f.at.line]),
    [
      ["src/page.ts", 1],
      ["src/page.ts", 2],
    ],
  );

  for (const finding of findings) assert.match(finding.guideline ?? "", /Inspect src\/main\.ts/);
});

await test("Filter by the imported member's phase, report opaque selections, and match package subpaths", () => {
  using app = createFixture({
    files: {
      "src/page.ts": [
        'import {type Secret, other} from "kit";',
        'import {Secret as api} from "kit";',
        'import * as host from "kit"; use(host);',
        'import "renderer/ui";',
        'import "renderer-extra";',
        'import whole = require("kit");',
        'import type Types = require("kit");',
      ].join("\n"),
    },
  });
  const rules = defineRules({
    kit: {
      guideline: "Use the public API.",
      rule: noImports({
        from: "src/**",
        phase: "runtime",
        to: [{ specifier: "kit", member: "Secret" }, { packages: "renderer" }],
      }),
    },
  });
  const findings = visitFixture(rules, { root: app.root });
  assert.deepEqual(
    findings.map((f) => f.at.line),
    [2, 3, 4, 6],
  );
  assert.match(findings[1]?.message ?? "", /Cannot exclude/);
  assert.match(findings[3]?.message ?? "", /Cannot exclude/);
});

await test("Type-only members can belong to a declaration that still loads the module", () => {
  const file = "src/server/db.ts";
  const from = "src/views/**";
  using app = createFixture({
    files: {
      [file]: "export type DB = {}; export const open = 1;",
      "src/views/cart.ts": [
        'import type { DB as First } from "../server/db.js";',
        'import { type DB as Second } from "../server/db.js";',
        'import { type DB as Third, open } from "../server/db.js";',
        'export { type DB } from "../server/db.js";',
        'export type { DB as Fourth } from "../server/db.js";',
        'export { open } from "../server/db.js";',
      ].join("\n"),
    },
  });
  const rules = defineRules({
    declaration: {
      guideline: "Move type imports.",
      rule: noImports({ from, to: file, phase: "type" }),
    },
    member: {
      guideline: "Use the public contract.",
      rule: noImports({ from, to: { file, member: "DB" }, phase: "type" }),
    },
  });
  const findings = visitFixture(rules, { root: app.root, scope: [file] });
  const lines = (name: string) =>
    findings.filter((item) => item.rule === name).map((item) => item.at.line);
  assert.deepEqual(lines("declaration"), [1, 5]);
  assert.deepEqual(lines("member"), [1, 2, 3, 4, 5]);
});

await test("namespace selections distinguish a static receiver from a value escaping at runtime", () => {
  const file = "src/api.ts";
  using app = createFixture({
    files: {
      [file]: "export const safe=1, secret=2;",
      "src/use.ts": [
        'import * as api from "./api.js";',
        "type api = { label: string };",
        'export const value = api["safe" as const];',
        "void (api).safe; void api!.safe; void (api as typeof api).safe;",
        "void (api satisfies typeof api).safe; type T = typeof api.secret;",
        "function local(api: typeof value) { return api; }",
      ].join("\n"),
      "src/direct.ts": 'import * as api from "./api.js"; void (api).secret;',
      "src/key.ts": 'import * as api from "./api.js"; const k = "safe"; void api[k as "safe"];',
      "src/call.ts": 'import * as api from "./api.js"; void Object(api).safe;',
      "src/reexport.ts": 'import * as api from "./api.js"; export {api};',
      "src/type.ts": 'import * as api from "./api.js"; export type {api};',
      "src/merged.ts": 'import * as api from "./api.js"; interface api {} void api.safe;',
    },
  });
  const rules = defineRules({
    secret: { guideline: "Use safe.", rule: noRuntimeImport({ to: file, member: "secret" }) },
  });
  const findings = visitFixture(rules, { root: app.root, scope: [file] });
  assert.deepEqual(findings.map(({ at }) => at.file).toSorted(), [
    "src/call.ts",
    "src/direct.ts",
    "src/key.ts",
    "src/reexport.ts",
  ]);
});

await test("A runtime boundary matches exact paths and names, excluding allowed callers even in incoming scans", () => {
  using app = createFixture({
    files: {
      "src/store.ts": "export const save=1, read=2; export type Key=string;",
      "src/ui/cart.ts": [
        'import {save as submit} from "../store.js";',
        'export {read as load} from "../store.js";',
        'import {type Key, read} from "../store.js";',
        'import api = require("store");',
        'import type {save as Type} from "store";',
        'import * as other from "store"; use(other);',
        'import {save} from "store/client";',
        'export {remove} from "store";',
      ].join("\n"),
      "src/ui/actions/save.ts": 'import {save} from "../../store.js";',
      "src/ui/allowed.ts": 'import {save} from "../store.js";',
      "src/main.ts": 'import {save} from "./store.js";',
    },
  });
  const rules = firstMatchingImport(
    defineRules({
      write: {
        guideline: "Write from actions.",
        rule: noRuntimeImport({
          from: "src/ui/**",
          to: ["store", "src/store.ts"],
          member: ["save", "remove", "Key"],
          except: ["src/ui/actions/**", "src/ui/allowed.ts"],
        }),
      },
      store: { guideline: "Use the loader.", rule: noRuntimeImport({ to: "store" }) },
    }),
  );
  const findings = visitFixture(rules, { root: app.root });
  assert.deepEqual(
    findings.map(({ at, rule }) => [at.file, at.line, rule]),
    [
      ["src/ui/cart.ts", 1, "write"],
      ["src/ui/cart.ts", 4, "write"],
      ["src/ui/cart.ts", 6, "write"],
      ["src/ui/cart.ts", 8, "write"],
    ],
  );
  assert.equal(findings[0]?.message, 'Imports "../store.js".');
  assert.equal(findings[0]?.guideline, "Write from actions.");
  const incoming = visitFixture(rules, { root: app.root, scope: ["src/store.ts"] });
  assert.deepEqual(incoming, findings.slice(0, 1));
  assert.throws(() => noRuntimeImport({ to: "store", except: "../other" }), /project-relative/);
  assert.throws(() => noRuntimeImport({ to: "store", member: [] }), /member/);
});

await test("A portable group allows its own files and exact dependencies, never an unknown target or a peer's private file", () => {
  using fixture = createFixture({
    files: {
      "modules/cart/submit.ts": [
        'import "./local.js";',
        'export type {Line} from "../orders/line.js";',
        'import "xstate";',
        'import "xstate/internal";',
        'import "@shop/contracts/orders";',
        'import "@shop/contracts-extra";',
        'import "./missing.js";',
        'import "../orders/contract.js";',
      ].join("\n"),
      "modules/cart/local.ts": "",
      "modules/orders/line.ts": "export interface Line {}",
      "modules/orders/contract.ts": "",
      "outside.ts": 'import "xstate/internal";',
      "entry.ts": 'import "./outside.js";',
    },
  });
  const rules = firstMatchingImport(
    defineRules({
      core: {
        guideline: "Inject effects.",
        rule: onlyImports({
          from: ["modules/**", "entry.ts"],
          allowWithin: "modules/*",
          to: [{ specifier: "xstate" }, { packages: "@shop/contracts" }, "modules/*/contract.ts"],
        }),
      },
      crossing: {
        guideline: "Keep private helpers local.",
        rule: importsAcross("modules/*", ({ to }) => to.file.endsWith("/line.ts")),
      },
    }),
  );
  const findings = visitFixture(rules, { root: fixture.root });
  assert.deepEqual(
    findings.map((f) => [f.rule, f.at.file, f.at.line]),
    [["core", "entry.ts", 1], ...[2, 4, 6, 7].map((n) => ["core", "modules/cart/submit.ts", n])],
  );
  const incoming = visitFixture(rules, { root: fixture.root, scope: ["modules/orders/line.ts"] });
  assert.deepEqual(incoming, [findings[1]]);
  assert.throws(() => onlyImports({ from: "app/**", to: [] }));
  // @ts-expect-error Allowing one member of a mixed import could hide the others.
  assert.throws(() => onlyImports({ from: "app/**", to: { specifier: "db", member: "read" } }));
});

await test("A custom file predicate receives the indexed file, including for aliases and permitted callers", () => {
  using fixture = createFixture({
    files: {
      "src/data/driver.ts": "export const driver = 1;",
      "src/api/private.ts": "export const ok = true;",
      "src/api/entry.ts": 'import "../data/driver.js";',
      "src/ui/page.ts": 'import "../data/driver.js"; import "outside";',
      "src/ui/page.test.ts": 'import "../data/driver.js";',
    },
  });
  const rules = defineRules({
    port: {
      guideline: "Use the public API.",
      rule: onlyImportedBy(
        [
          (file, project) => project.files.has(file) && file.startsWith("src/data/"),
          { specifier: "outside" },
        ],
        ({ from }) => from.file.endsWith(".test.ts") || from.file.endsWith("/entry.ts"),
      ),
    },
    driver: {
      guideline: "Use the public API.",
      rule: noImports({
        from: (file) => file.endsWith("page.ts"),
        to: (file) => file.endsWith("driver.ts"),
      }),
    },
  });
  const result = visitFixture(rules, { root: fixture.root });
  assert.deepEqual(
    result.map((f) => [f.rule, f.at.file]),
    [
      ["port", "src/ui/page.ts"],
      ["port", "src/ui/page.ts"],
      ["driver", "src/ui/page.ts"],
    ],
  );
  const invalid = defineRules({
    port: {
      guideline: "Use the public API.",
      // @ts-expect-error Untyped clients must not silently turn a promise into an exemption.
      rule: onlyImportedBy("src/data/**", () => Promise.resolve(true)),
    },
  });
  assert.throws(() => visitFixture(invalid, { root: fixture.root }), /boolean/);
});

await test("Use the original specifier as a fallback only for explicit resolved targets", () => {
  using fixture = createFixture({
    files: {
      "client/private.ts": "export const item = 1;",
      ".tools/index.ts": [
        'import "client/missing";',
        'import "../client/private.js";',
        'import "client-else/not-matched";',
      ].join("\n"),
    },
  });
  const rules = defineRules({
    file: {
      guideline: "Use the public API.",
      rule: onlyImportedBy("client/**", "src/allowed.ts"),
    },
    path: {
      guideline: "Use the public API.",
      rule: onlyImportedBy({ resolved: "client/**" }, "src/allowed.ts"),
    },
  });
  const findings = visitFixture(rules, { root: fixture.root });
  assert.deepEqual(
    findings.map((f) => [f.rule, f.at.line, f.guideline]),
    [
      ["file", 2, "Use the public API."],
      ["path", 1, "Use the public API."],
      ["path", 2, "Use the public API."],
    ],
  );
});

await test("An import exception can allow just a type edge and never sees unrelated imports", () => {
  using fixture = createFixture({
    files: {
      "src/view.ts": [
        'import type { Request } from "./transport.js";',
        'import { send, type Reply } from "./transport.js";',
        'import "unrelated";',
        'import { ipc as native } from "host";',
      ].join("\n"),
      "src/transport.ts":
        "export const send=1; export type Request=string; export type Reply=string;",
      "src/ipc.ts": 'import { ipc } from "host";',
    },
  });
  const visits: number[] = [];
  const rules = firstMatchingImport(
    defineRules({
      transport: {
        guideline: "Call the gateway.",
        rule: noImports({
          from: "src/view.ts",
          to: "src/transport.ts",
          except: ({ edge }) => {
            visits.push(edge.line);
            return edge.phase === "type";
          },
        }),
      },
      host: {
        guideline: "Use the typed transport.",
        rule: noRuntimeImport({ to: "host", member: "ipc", except: "src/ipc.ts" }),
      },
    }),
  );
  const findings = visitFixture(rules, { root: fixture.root });
  assert.deepEqual(visits, [1, 2]);
  assert.deepEqual(
    findings.map((f) => [f.at.line, f.guideline]),
    [
      [2, "Call the gateway."],
      [4, "Use the typed transport.\nInspect src/ipc.ts, the caller permitted by this rule."],
    ],
  );
});
