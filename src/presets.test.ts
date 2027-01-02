import assert from "node:assert/strict";
import { test } from "node:test";

import { definePreset, defineProject, defineRules, moduleRef } from "./index.ts";
import { definePortableModule } from "./portability.ts";
import {
  electronIpc,
  headlessFeatures,
  hosts,
  layers,
  operationRegistry,
  portableModule,
  react,
  workflows,
} from "./presets.ts";
import { createFixture, testLayout, testProject } from "./testing.ts";

const operation = "src/features/orders/list.public.ts";
const cli = "src/cli/list.ts";
const entry = {
  "src/features/orders/contract.ts": "export interface Order { id: string }",
  [operation]:
    'import type { Order } from "./contract.js"; export function list(orders: Order[]) { return orders; }',
};

testProject(defineProject({ presets: [headlessFeatures(), react({ effects: "forbid" })] }), {
  name: "the CLI and renderer share an operation without bringing the UI into the feature",
  valid: [
    {
      ...entry,
      [cli]: 'import { list } from "../features/orders/list.public.js"; list([]);',
      "src/renderer/list.tsx":
        'import { useState } from "react"; import { list } from "../features/orders/list.public.js";',
    },
  ],
  invalid: [
    {
      files: {
        ...entry,
        [cli]: 'import type { Order } from "../features/orders/contract.js";',
        [operation]: [
          'import type { Order } from "./contract.js";',
          "export type Alias = Order;",
          'import type { ReactNode } from "react";',
          'import { shell } from "electron";',
          'import "react-dom/client";',
          'import "@xstate/react";',
          'import "@xstate/store-react";',
        ].join("\n"),
        "src/renderer/list.tsx": 'import { useEffect } from "react";',
      },
      at: [
        { file: cli, line: 1, code: "private_import" },
        { file: operation, line: 2, code: "public_type_alias" },
        { file: operation, line: 3, code: "restricted_import", ruleId: "headless/dependencies" },
        { file: operation, line: 4, code: "restricted_import", ruleId: "headless/dependencies" },
        { file: operation, line: 5, code: "restricted_import", ruleId: "headless/dependencies" },
        { file: operation, line: 6, code: "restricted_import", ruleId: "headless/dependencies" },
        { file: operation, line: 7, code: "restricted_import", ruleId: "headless/dependencies" },
        {
          file: "src/renderer/list.tsx",
          line: 1,
          code: "restricted_import",
          ruleId: "react/no-product-effects",
        },
      ],
    },
  ],
});

await test("workspace exports preserve private features and shared external contracts", () => {
  const under = "packages/shop/src/features";
  using fixture = createFixture({
    files: {
      "package.json": JSON.stringify({ workspaces: ["packages/shop", "packages/contracts"] }),
      "packages/shop/package.json": JSON.stringify({
        name: "@shop/features",
        exports: {
          ".": "./src/features/orders/list.public.ts",
          "./types": "./src/features/orders/contract.ts",
          "./store": "./src/features/orders/store.ts",
        },
      }),
      "packages/contracts/package.json": JSON.stringify({
        name: "@shop/contracts",
        exports: { ".": "./contract.ts" },
      }),
      "packages/contracts/contract.ts": "export interface Product { id: string }",
      [`${under}/orders/list.public.ts`]: 'import type { Product } from "@shop/contracts";',
      [`${under}/orders/contract.ts`]: "export interface Order { id: string }",
      [`${under}/orders/store.ts`]: "",
      [cli]: [
        'import "@shop/features";',
        'import type { Order } from "@shop/features/types";',
        'import "@shop/features/store";',
      ].join("\n"),
    },
  });
  const input = { root: fixture.root, scope: [cli, under] };
  assert.deepEqual(defineProject({}).inspect(input).issues, []);
  const project = defineProject({ presets: [headlessFeatures({ under })] });
  assert.deepEqual(
    project
      .inspect(input)
      .issues.map((issue) => [issue.file, issue.line, "ruleId" in issue && issue.ruleId]),
    [
      [cli, 2, "headless/private-exports"],
      [cli, 3, "headless/private-exports"],
    ],
  );
});

testLayout(
  defineProject({
    presets: [headlessFeatures({ under: "app/modules" })],
    layout: { extend: { featuresIn: ["lib/areas"] } },
  }),
  {
    name: "public-only entries preserve default and extended roots without turning internal contracts into nested owners",
    expect: {
      "src/features/books/data/contract.ts": { owner: "src/features/books", role: "internal" },
      "app/modules/orders/data/contract.ts": { owner: "app/modules/orders", role: "internal" },
      "lib/areas/accounts/store.ts": { owner: "lib/areas/accounts", role: "internal" },
      "app/modules/orders/history/view.public.tsx": {
        owner: "app/modules/orders/history",
        role: "entry",
      },
      "src/composition/start.ts": { owner: "src/composition", composition: "src/composition" },
    },
  },
);

await test("automatic JSX is detected once per UI tree without banning headless TSX files", () => {
  const view = "src/features/orders/view.public.tsx";
  const card = "src/features/orders/card.jsx";
  using fixture = createFixture({
    files: {
      "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx" } }),
      [view]: [
        "export const title = <h1>Orders</h1>;",
        "export const row = <Row />;",
        "export const table = <><Header /><main><Table /></main></>;",
      ].join("\n"),
      [card]: "export const card = <Card />;",
      "src/features/orders/serialize.tsx": 'export const serialize = <T,>(input: T) => "<div />";',
      "src/renderer/view.tsx": "export const view = <section />;",
    },
  });
  const input = { root: fixture.root };
  assert.deepEqual(defineProject({ presets: [react()] }).inspect(input).issues, []);
  const project = defineProject({ presets: [headlessFeatures(), react()] });
  const result = project.discover(input);
  assert.deepEqual(
    result.report.issues.map(({ file, line, code }) => [file, line, code]),
    [
      [card, 1, "restricted_jsx"],
      [view, 1, "restricted_jsx"],
      [view, 2, "restricted_jsx"],
      [view, 3, "restricted_jsx"],
    ],
  );
  assert.equal(result.coding.noJsx, 3);
  assert.deepEqual(result.report.dependencies, []);
  assert.ok(result.baseline.entries.every((item) => "subject" in item && item.subject));
});

await test("headless roots are configurable and source checks are opt-in project conventions", () => {
  const file = "app/operations/BadName.ts";
  using fixture = createFixture({
    files: {
      [file]: [
        'import "react/jsx-runtime";',
        "function send(a, b, c) {}",
        "function save(id: string, force?: boolean) {}",
        "const calls = { [contractGroup]: 1, ...hidden };",
        "const unrelated = { [other]: 1, ...hidden };",
      ].join("\n"),
      [operation]: 'import "react";',
    },
  });
  const input = { root: fixture.root };
  assert.deepEqual(defineProject({}).inspect(input).issues, []);
  const project = defineProject({ presets: [headlessFeatures({ under: "app/operations" })] });
  const result = project.inspect(input);
  assert.ok(result.issues.every((issue) => issue.file === file));
  assert.match(
    result.issues.find(({ code }) => code === "restricted_import")?.message ?? "",
    /UI bindings.*host.*react\/jsx-runtime/,
  );
  assert.deepEqual(result.issues.map(({ code }) => code).toSorted(), [
    "explicit_members",
    "max_parameters",
    "named_options",
    "restricted_import",
    "source_path",
  ]);
});

const layout = {
  rootWorkspace: "package",
  production: "all",
  publicEntries: "public-only",
  ownership: [
    {
      under: "server",
      by: "layer",
      layers: ["domain", "application", "adapters", "infrastructure"],
      standalone: ["composition"],
    },
  ],
  composition: ["server/composition"],
} as const;
testLayout(
  defineProject({
    layout: { ...layout, publicEntries: (file) => file.endsWith(".ts") },
    presets: [headlessFeatures({ under: "app/modules" })],
  }),
  {
    name: "a custom layout keeps its own roots and can narrow the public module convention",
    expect: {
      "app/modules/other/private.ts": { owner: null, role: "internal" },
      "app/modules/orders/contract.ts": { owner: "app/modules/orders", role: "internal" },
      "app/modules/orders/list.public.js": { owner: "app/modules/orders", role: "internal" },
      "app/modules/orders/list.public.ts": { owner: "app/modules/orders", role: "entry" },
    },
  },
);
const domain = "server/orders/domain/price.ts";
const service = "server/orders/application/price.ts";
const store = "server/orders/adapters/store.ts";
const connection = "server/data/infrastructure/connect.public.ts";
const start = "server/composition/start.ts";
const server = {
  [domain]: "export const total = 0;",
  [service]: 'import "../domain/price.js";',
  [store]:
    'import "../application/price.js"; import "../../data/infrastructure/connect.public.js"; import "pg";',
  [connection]: "export const connect = 1;",
  [start]: 'import "../orders/adapters/store.js";',
};
const workspace = {
  "package.json": JSON.stringify({ workspaces: ["server/data", "server/orders"] }),
  "server/orders/package.json": JSON.stringify({ name: "@shop/orders" }),
  "server/data/package.json": JSON.stringify({
    name: "@shop/data",
    exports: {
      ".": "./infrastructure/connect.public.ts",
      "./raw": "./infrastructure/raw.ts",
      "./driver": "./adapters/driver.ts",
    },
  }),
  [connection]: "export const connect = 1;",
  "server/data/infrastructure/raw.ts": "",
  "server/data/adapters/driver.ts": "",
};

testProject(
  defineProject({
    layout,
    allowWiring: [{ from: start, to: store }],
    presets: [headlessFeatures(), layers({ infrastructure: "infrastructure", packages: ["pg"] })],
  }),
  {
    name: "a layered feature wires private adapters only at composition",
    valid: [
      server,
      { ...workspace, [store]: 'import "@shop/data";', [start]: 'import "@shop/data";' },
    ],
    invalid: [
      {
        files: {
          ...server,
          [start]: 'import "../orders/adapters/spare.js";',
          "server/orders/adapters/spare.ts": "",
          [domain]: 'import "node:fs";\nimport "../application/price.js";',
          [service]: 'import type { Client } from "pg";\nimport "../adapters/store.js";',
          [store]: "",
          "server/orders/adapters/client.public.ts": "",
          "server/orders/help.ts": 'import "../data/infrastructure/connect.public.js";',
        },
        at: [
          { file: start, line: 1, code: "private_import" },
          {
            file: "server/orders/adapters/client.public.ts",
            line: 1,
            code: "private_entry",
            ruleId: "layers/private-adapters",
          },
          { file: service, line: 1, code: "restricted_import", ruleId: "layers/dependencies" },
          { file: service, line: 2, code: "restricted_import", ruleId: "layers/dependencies" },
          { file: domain, line: 1, code: "restricted_import", ruleId: "layers/domain" },
          { file: domain, line: 2, code: "restricted_import", ruleId: "layers/domain" },
          {
            file: "server/orders/help.ts",
            line: 1,
            code: "restricted_import",
            ruleId: "layers/infrastructure",
          },
        ],
      },
      {
        files: {
          ...workspace,
          [store]: 'import "@shop/data/raw";\nimport "@shop/data/driver";',
          [start]: 'import "@shop/data/driver";',
        },
        at: [
          { file: start, line: 1, code: "restricted_import", ruleId: "layers/adapters" },
          {
            file: store,
            line: 1,
            code: "restricted_import",
            ruleId: "layers/private-infrastructure",
          },
          { file: store, line: 2, code: "restricted_import", ruleId: "layers/adapters" },
        ],
      },
    ],
  },
);

const workflow = "src/features/orders/workflow.public.ts";
const machine = "src/features/orders/machine.ts";
const api = "src/renderer/observe.public.ts";
const marked = defineProject({
  presets: [
    workflows({
      under: "src/features",
      publicUnder: "src/renderer",
      dependencies: ["@shop/contracts"],
    }),
  ],
});

testProject(marked, {
  name: "only marked workflow owners require injected effects, while public APIs keep XState private",
  valid: [
    {
      "package.json": JSON.stringify({ workspaces: ["packages/contracts"] }),
      "packages/contracts/package.json": JSON.stringify({
        name: "@shop/contracts",
        exports: { "./orders": "./orders.ts" },
      }),
      "packages/contracts/orders.ts": "",
      [workflow]: 'import "./machine.js";',
      [machine]:
        'import "xstate"; import "@shop/contracts/orders"; function load(fetch) { return fetch(url); }',
      [api]: 'import "./observe.js"; import { useSelector } from "@xstate/store-react";',
      "src/renderer/observe.ts": 'import "@xstate/react";',
      "src/features/orders/history/list.public.ts": "fetch(url);",
    },
  ],
  invalid: [
    {
      files: {
        [workflow]: 'import type { ActorRef } from "xstate";',
        [machine]:
          'globalThis.fetch(url);\nsetTimeout(run);\nnavigator.sendBeacon(url);\nimport "pg";',
        [api]: 'import "@xstate/react";',
      },
      at: [
        { file: machine, line: 1, code: "restricted_global", ruleId: "workflow/effects" },
        { file: machine, line: 2, code: "restricted_global", ruleId: "workflow/effects" },
        { file: machine, line: 3, code: "restricted_global", ruleId: "workflow/effects" },
        { file: machine, line: 4, code: "restricted_import", ruleId: "workflow/portable" },
        { file: workflow, line: 1, code: "restricted_import", ruleId: "workflow/api" },
        { file: api, line: 1, code: "restricted_import", ruleId: "workflow/api" },
      ],
    },
    {
      files: {
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            paths: {
              xstate: ["./src/renderer/observe.public.ts"],
              "@shop/contracts/*": ["./src/renderer/*.public.ts"],
            },
          },
        }),
        [workflow]: "",
        [machine]: 'import "xstate";\nimport "@shop/contracts/observe";',
        [api]: "",
      },
      at: [
        { file: machine, line: 1, code: "restricted_import", ruleId: "workflow/portable" },
        { file: machine, line: 2, code: "restricted_import", ruleId: "workflow/portable" },
      ],
    },
  ],
});

testProject(defineProject({ presets: [workflows({ under: "src/features" })] }), {
  name: "open workflow dependencies still keep timing inside the machine",
  valid: [
    {
      [workflow]: 'import "./machine.js";',
      [machine]: 'import { setup } from "xstate"; import type { TimerOptions } from "node:timers";',
    },
  ],
  invalid: [
    {
      files: {
        [workflow]: 'import type { ActorRef } from "xstate";',
        [machine]: 'import { setTimeout as delay } from "node:timers/promises";\nimport "timers";',
      },
      at: [
        { file: machine, line: 1, code: "restricted_import", ruleId: "workflow/timers" },
        { file: machine, line: 2, code: "restricted_import", ruleId: "workflow/timers" },
        { file: workflow, line: 1, code: "restricted_import", ruleId: "workflow/api" },
      ],
    },
  ],
});

await test("a scoped scan rebinds workflow markers to each complete inventory", () => {
  const files = { [machine]: "fetch(url);" };
  using plain = createFixture({ files });
  using owner = createFixture({ files: { ...files, [workflow]: "" } });
  const scan = (root: string) =>
    marked.inspect({ root, scope: [machine] }).issues.map(({ code }) => code);
  assert.deepEqual(scan(plain.root), []);
  assert.deepEqual(scan(owner.root), ["restricted_global"]);
  assert.deepEqual(scan(plain.root), []);
});

const desktop = "src/desktop/window.public.ts";
const mcp = "src/mcp/list.ts";
const handler = "src/server/list.public.ts";
const separated = hosts({
  application: { under: "src/features", shared: true },
  desktop: { under: "src/desktop", packages: ["electron"] },
  cli: { under: "src/cli" },
  mcp: { under: "src/mcp" },
  server: { under: "src/server" },
});
const call = 'import { list } from "../features/orders/list.public.js";';
testProject(defineProject({ presets: [separated, headlessFeatures()] }), {
  name: "hosts consume the shared operation independently of other host sources and packages",
  valid: [{ ...entry, [cli]: call, [mcp]: call, [desktop]: `import "electron"; ${call}` }],
  invalid: [
    {
      files: {
        "tsconfig.json": JSON.stringify({
          compilerOptions: { paths: { "@window": ["./src/desktop/window.public.ts"] } },
        }),
        [cli]: 'import "@window";',
        [desktop]: 'import "../server/list.public.js";',
        [mcp]: 'import type { BrowserWindow } from "electron";',
        [operation]: 'import "electron";',
        [handler]: "",
      },
      at: [
        { file: cli, line: 1, code: "restricted_import", ruleId: "hosts/desktop" },
        { file: desktop, line: 1, code: "restricted_import", ruleId: "hosts/server" },
        { file: operation, line: 1, code: "restricted_import", ruleId: "hosts/desktop" },
        { file: mcp, line: 1, code: "restricted_import", ruleId: "hosts/desktop" },
      ],
    },
  ],
});

const registry = "src/composition/groups.ts";
const declaration = "src/features/orders/list-operations.public.ts";
const binding = "src/kernel/declare.public.ts";
const registration = {
  under: "src/features",
  target: moduleRef(binding, "@shop/operations"),
  members: ["operationsFor"],
  registry,
};
const declare =
  'import { operationsFor as group } from "../../kernel/declare.public.js"; export const orders = group();';
const declarations = { [binding]: "export function operationsFor() {}", [declaration]: declare };
testProject(defineProject({ presets: [operationRegistry(registration)] }), {
  name: "the operation registry must load a declaration at runtime even when only the registry changes",
  scope: [registry],
  valid: [
    { ...declarations, [registry]: 'import "../features/orders/list-operations.public.js";' },
  ],
  invalid: [
    {
      files: {
        ...declarations,
        [registry]: 'import type { orders } from "../features/orders/list-operations.public.js";',
        [operation]: declare,
      },
      at: [
        {
          file: declaration,
          line: 1,
          code: "missing_registration",
          ruleId: "operations/registration",
        },
        {
          file: operation,
          line: 1,
          code: "missing_registration",
          ruleId: "operations/registration",
        },
      ],
    },
  ],
});

const inlineOperation =
  'import { type operationsFor as group, helper } from "../../kernel/declare.public.js";';
const inlineDeclarations = {
  [binding]: "export const operationsFor = 1, helper = 2;",
  [declaration]: inlineOperation,
  [operation]: 'import type {operationsFor} from "../../kernel/declare.public.js";',
};
testProject(
  defineProject({ presets: [operationRegistry({ ...registration, includeInlineTypes: true })] }),
  {
    name: "inline type bindings follow the same declaration and runtime registration rules",
    valid: [
      {
        ...inlineDeclarations,
        [registry]: 'import "../features/orders/list-operations.public.js";',
      },
    ],
    invalid: [
      {
        files: {
          ...inlineDeclarations,
          [registry]: 'import type {orders} from "../features/orders/list-operations.public.js";',
        },
        at: [
          {
            file: declaration,
            line: 1,
            code: "missing_registration",
            ruleId: "operations/registration",
          },
        ],
      },
      {
        files: { [binding]: inlineDeclarations[binding], [operation]: inlineOperation },
        at: [
          {
            file: operation,
            line: 1,
            code: "missing_registration",
            ruleId: "operations/registration",
          },
          { file: operation, line: 1, code: "restricted_import", ruleId: "operations/declaration" },
        ],
      },
    ],
  },
);

await test("inline matching accepts an exact source path or an original specifier", () => {
  using fixture = createFixture({
    files: {
      [binding]: inlineDeclarations[binding],
      [operation]: inlineOperation,
    },
  });
  for (const target of [binding, "../../kernel/declare.public.js"]) {
    const rule = operationRegistry({ ...registration, target, includeInlineTypes: true });
    const project = defineProject({ presets: [rule] });
    assert.deepEqual(
      project.inspect({ root: fixture.root }).issues.map(({ code }) => code),
      ["missing_registration", "restricted_import"],
    );
  }
});

const splitPackage = (name: string) => ({
  [`packages/${name}/package.json`]: JSON.stringify({
    name,
    type: "module",
    exports: { ".": { types: "./types.public.ts", default: "./api.public.ts" } },
  }),
  [`packages/${name}/types.public.ts`]:
    "export type operationsFor = string; export type ipcRenderer = number;",
  [`packages/${name}/api.public.ts`]: "export const helper = 1;",
});

await test("keeps runtime grants when inline type selections resolve to a different file", () => {
  const view = "src/desktop/panel.ts";
  using app = createFixture({
    files: {
      "package.json": JSON.stringify({ type: "module", workspaces: ["packages/*"] }),
      ...splitPackage("kernel"),
      ...splitPackage("electron"),
      [operation]: 'import { type operationsFor as make, helper } from "kernel";',
      [declaration]: 'import type { operationsFor } from "kernel";',
      [view]: 'import { type ipcRenderer as ipc, helper } from "electron";',
    },
  });
  const scan = (includeInlineTypes: boolean) =>
    defineProject({
      presets: [
        operationRegistry({
          ...registration,
          target: "packages/kernel/api.public.ts",
          includeInlineTypes,
        }),
        electronIpc({ under: "src/desktop", includeInlineTypes }),
      ],
    }).inspect({ root: app.root });
  const baseline = scan(false);
  assert.deepEqual(baseline.issues, []);
  assert.deepEqual(
    baseline.dependencies
      .filter(({ file }) => file === operation)
      .map(({ target, selections }) => [target, selections.map((s) => s.name)]),
    [
      ["packages/kernel/api.public.ts", ["helper"]],
      ["packages/kernel/types.public.ts", ["operationsFor"]],
    ],
  );
  const strict = scan(true);
  assert.deepEqual(strict.dependencies, baseline.dependencies);
  assert.deepEqual(
    strict.issues.map((issue) => [issue.file, "ruleId" in issue && issue.ruleId]),
    [
      [view, "electron/renderer"],
      [operation, "operations/registration"],
      [operation, "operations/declaration"],
    ],
  );
});

await test("the default only checks value bindings", () => {
  using fixture = createFixture({ files: inlineDeclarations });
  const project = defineProject({ presets: [operationRegistry(registration)] });
  assert.deepEqual(project.inspect({ root: fixture.root }).issues, []);
});

await test("optional registries keep checking declaration locations when the registry is absent", () => {
  using fixture = createFixture({
    files: {
      ...declarations,
      [operation]: declare,
      [machine]: 'import type { operationsFor } from "../../kernel/declare.public.js";',
    },
  });
  for (const options of [{}, { registryImport: "side-effect" as const }]) {
    const project = defineProject({
      presets: [operationRegistry({ ...registration, ...options, when: "registry-exists" })],
    });
    assert.deepEqual(
      project.inspect({ root: fixture.root }).issues.map(({ file, code }) => [file, code]),
      [[operation, "restricted_import"]],
    );
  }
});

const kernel = definePortableModule({
  files: [binding, "src/kernel/types.ts"],
  dependencies: ["zod"],
});
testProject(defineProject({ presets: [portableModule(kernel)] }), {
  name: "a portable kernel imports only declared source files and exact external dependencies",
  valid: [{ [binding]: 'import "./types.js"; import "zod";', "src/kernel/types.ts": "" }],
  invalid: [
    {
      files: {
        [binding]: 'import type { Product } from "./product.js";\nimport "zod/v4";',
        "src/kernel/product.ts": "export interface Product {}",
      },
      at: [
        { file: binding, line: 1, code: "restricted_import", ruleId: "module/portable" },
        { file: binding, line: 2, code: "restricted_import", ruleId: "module/portable" },
      ],
    },
  ],
});

await test("inventory-dependent presets keep project diagnostics first and reject incompatible settings", () => {
  using fixture = createFixture({ files: { [workflow]: 'import "xstate";' } });
  const input = { root: fixture.root };
  const custom = defineRules("forbid-import", {
    "shop/api": { target: "xstate", message: "Use the shop operation." },
  });
  const project = defineProject({
    rules: () => [custom],
    presets: [workflows({ under: "src/features" })],
  });
  const [issue] = project.inspect(input).issues;
  assert.ok(issue && "ruleId" in issue && issue.ruleId === "shop/api");
  const presets = [headlessFeatures()];
  assert.throws(
    () => defineProject({ presets, layout: { ...layout, publicEntries: "standard" } }),
    /layout.publicEntries/,
  );
  assert.throws(
    () => defineProject({ presets, conventions: { publicTypeAliases: "allow" } }),
    /publicTypeAliases/,
  );
  assert.throws(() => defineProject({ presets, publicTypeAliases: "allow" }), /publicTypeAliases/);
  assert.throws(() => defineProject({ presets: [layers()] }).inspect(input), /layout.ownership/);
  assert.throws(() => layers({ domain: "application" }), /distinct/);
  assert.throws(() => hosts({ app: { under: "src" }, cli: { under: "src/cli" } }), /Overlapping/);
  // @ts-expect-error Async factories cannot participate in synchronous checks.
  assert.throws(() => definePreset({ rules: [], rulesFor: async () => [] }), /synchronous/);
  const invalid = { under: "src", marker: "workflow.public.ts", dependences: [] };
  assert.throws(() => workflows(invalid), /dependences/);
  assert.throws(
    // @ts-expect-error Omit registryImport to allow lazy imports.
    () => operationRegistry({ ...registration, registryImport: "lazy" }),
    /registryImport/,
  );
});
