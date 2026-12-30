import assert from "node:assert/strict";
import { test } from "node:test";

import { oxlint } from "../adapters/oxlint.ts";
import { runLint } from "../testing.ts";
import {
  definePlugin,
  defineRules,
  noCallsInCallback,
  noReceiverInCallback,
  requireCallOrder,
} from "../plugin.ts";

const sdk = new URL("../plugin.ts", import.meta.url).href;
const plugin = `
  import { definePlugin, defineRules, noCallsInCallback, noReceiverInCallback, requireCallOrder } from "${sdk}";
  export default definePlugin({
    name: "app",
    rules: defineRules({
      retry: {
        guideline: "Let the workflow decide when to retry.",
        rule: noCallsInCallback({
          of: { from: "react", names: ["useEffect", "useLayoutEffect"] },
          methods: ["retry"],
        }),
      },
      selector: {
        guideline: "Read the snapshot in the selector.",
        rule: noCallsInCallback({
          of: { from: "@xstate/react", names: ["useSelector"] },
          argumentIndex: 1,
          methods: ["send"],
        }),
      },
      plugins: {
        guideline: "Serve the embed assets before the worker handles requests.",
        rule: requireCallOrder({
          property: "plugins",
          before: { name: "serveEmbedBuild" },
          after: { from: "@cloudflare/vite-plugin", name: "cloudflare" },
        }),
      },
      transaction: {
        guideline: "Use the transaction passed to the callback.",
        rule: noReceiverInCallback({ method: "transaction" }),
      },
    }),
  });
`;

function lint(source: string) {
  const result = runLint(oxlint({}, { reviewWarnings: ["app/retry", "app/transaction"] }), {
    dependencies: ["oxlint"],
    files: {
      "plugin.ts": plugin,
      ".oxlintrc.json": JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: ["./plugin.ts"],
        rules: {
          "app/retry": "warn",
          "app/selector": "error",
          "app/plugins": "error",
          "app/transaction": "warn",
        },
      }),
      "subject.tsx": source,
    },
    scope: ["subject.tsx"],
  });
  assert.equal(result.checked, 1);

  return result.findings.toSorted((a, b) => a.at.line - b.at.line);
}

await test("effects reach direct calls and local helpers once, without following event handlers", () => {
  const findings = lint(`import { useEffect as sync } from "react";
import * as React from "react";
import { useEffect as other } from "other";
export function Dialog(op, subscribe) {
  sync(() => { if (op.ready) op.retry(); }, [op]);
  React.useLayoutEffect(again, [op]);
  function again() { replay(); replay(); }
  const replay = () => { op["retry"](); again(); };
  sync(op.retry, [op]);
  sync(() => subscribe(() => op.retry()), [op]);
  sync(() => { const again = () => op.read(); again(); }, [op]);
  other(() => op.retry());
  return <button onClick={() => op.retry()}>Retry</button>;
}
export function shadow(sync, op) { sync(() => op.retry()); }`);
  assert.deepEqual(
    findings.map((item) => item.at.line),
    [5, 8, 9],
  );
  assert.ok(findings.every((item) => item.rule === "app/retry" && item.review));
  assert.match(findings[0]?.message ?? "", /useEffect.*retry/);
});

await test("callbacks run static initializers and computed keys, but not instance fields", () => {
  const findings = lint(`import { useEffect } from "react";
useEffect(() => {
  class Example {
    field = op.retry();
    static value = op.retry();
    [op.retry()] = null;
  }
  return () => new Example();
});`);
  assert.deepEqual(
    findings.map((item) => item.at.line),
    [5, 6],
  );
});

await test("callback resolution stays on the local binding across TypeScript declarations", () => {
  const findings = lint(`import { useEffect } from "react";
function run() { api.retry(); }
function view() {
  function run(): void;
  function run() { api.read(); }
  useEffect(run, []);
}
declare function external(): void;
useEffect(external, []);
type Reload = () => void;
const Reload: Reload = () => api.retry();
useEffect(() => Reload(), []);`);
  assert.deepEqual(
    findings.map(({ at }) => at.line),
    [11],
  );
});

await test("TypeScript type declarations do not shadow hook values or callback implementations", () => {
  const findings = lint(`type useEffect = () => void;
import { useEffect } from "react";
import { useSelector } from "@xstate/react";
const retry = () => op.retry();
function view<useSelector>() {
  interface useEffect {}
  type retry = string;
  useEffect(retry, []);
  useSelector(actor, () => actor.send(1));
}
function shadow(useEffect) { useEffect(() => op.retry()); }
function local() { const useSelector = custom; useSelector(actor, () => actor.send(2)); }
useEffect(() => op.retry());`);
  assert.deepEqual(
    findings.map(({ rule, at }) => [rule, at.line]),
    [
      ["app/retry", 4],
      ["app/selector", 9],
      ["app/retry", 13],
    ],
  );
});

await test("only the chosen callback argument is checked, including aliased imports and typed calls", () => {
  const findings = lint(`import { useSelector as select } from "@xstate/react";
import React from "react";
select(() => actor.send(1), () => state.matches("done"), () => actor.send(2));
select(actor, () => actor?.send?.({ type: "RESET" }));
React.useEffect((() => { (op as Operation).retry!(); }) satisfies Effect, []);
select(actor, (run) => run());
select(actor, () => { const send = () => actor.send(3); return send; });
select(actor, () => actor[method]());
import { default as Hooks, type useEffect } from "react";
Hooks["useEffect"](() => op.retry());
useEffect(() => op.retry());
React[hook](() => op.retry());`);
  assert.deepEqual(
    findings.map((item) => [item.rule, item.at.line]),
    [
      ["app/selector", 4],
      ["app/retry", 5],
      ["app/retry", 10],
    ],
  );
});

await test("call helpers match static template keys and leave interpolations unresolved", () => {
  const findings = lint(
    [
      'import * as React from "react";',
      'import * as cf from "@cloudflare/vite-plugin";',
      "function serveEmbedBuild() {} const ctx = makeContext();",
      "React[`useEffect`](() => op[`retry`]());",
      "React.useEffect(() => op[`re${'try'}`]());",
      "ctx[`db`][`transaction`](tx => ctx[`db`].insert());",
      "ctx.db.transaction(tx => ctx[`d${'b'}`].insert());",
      "const bad = { [`plugins`]: [cf[`cloudflare`](), serveEmbedBuild()] };",
      "const dynamic = { [`plugins${suffix}`]: [cf.cloudflare(), serveEmbedBuild()] };",
    ].join("\n"),
  );
  assert.deepEqual(
    findings.map(({ rule, at }) => [rule, at.line]),
    [
      ["app/retry", 4],
      ["app/transaction", 6],
      ["app/plugins", 8],
    ],
  );
});

await test("plugin order is local to one literal array and tolerates optional plugins", () => {
  const findings = lint(`import { cloudflare as worker } from "@cloudflare/vite-plugin";
function serveEmbedBuild() {}
const good = { plugins: [serveEmbedBuild(), other(), worker()] };
const bad = { plugins: [worker(), ...extras, serveEmbedBuild()] as const };
const absent = { plugins: [worker()] };
const otherConfig = { plugins: [serveEmbedBuild()] };
const unrelated = { hooks: [worker(), serveEmbedBuild()] };
function local(worker) { return { plugins: [worker(), serveEmbedBuild()] }; }
function another(serveEmbedBuild) { return { plugins: [worker(), serveEmbedBuild()] }; }`);
  assert.deepEqual(
    findings.map((item) => [item.rule, item.at.line]),
    [["app/plugins", 4]],
  );
  assert.match(findings[0]?.message ?? "", /cloudflare.*serveEmbedBuild/);
});

await test("transaction callbacks also read a receiver through static destructuring", () => {
  const findings = lint(`function save(ctx, key) {
  ctx.db.transaction(tx => { const { db } = ctx; db.insert(); });
  ctx.db.transaction(tx => { const { db: handle = tx } = ctx; handle.insert(); });
  ctx.db.transaction(tx => { let handle; ({ ["db"]: handle } = ctx); });
  ctx.db.transaction(tx => { const { db: { insert } } = ctx; insert(); });
  ctx.db.transaction(tx => { const { other, [key]: maybe, ...rest } = ctx; });
  ctx.db.transaction(tx => { const ctx = { db: tx }; const { db } = ctx; });
  ctx.db.transaction(tx => { const { db } = tx; });
}
class Repo {
  save() {
    this.db.transaction(tx => { const { db } = this; db.insert(); });
    this.db.transaction(function (tx) { const { db } = this; });
  }
}`);
  assert.deepEqual(
    findings.map(({ at }) => at.line),
    [2, 3, 4, 5, 12],
  );
  assert.ok(findings.every(({ rule }) => rule === "app/transaction"));
});

await test("a transaction uses its own binding, including savepoints and lexical this", () => {
  const findings = lint(`import { db } from "./database";
db.transaction(async (tx) => {
  await db.insert(table);
  await tx.update(table);
  await tx.transaction(async (savepoint) => {
    await tx.delete(table);
    await savepoint.delete(table);
  });
  return build({ db: tx });
});
db.transaction(db => db.select());
db.transaction(async (tx) => { const db = tx; return db.select(); });
class Service {
  save() {
    this.db.transaction((tx) => this.db.insert(table));
    this.db.transaction((tx) => new Repo(tx));
    this.db.transaction(function (tx) { return this.db.insert(table); });
    this.db.transaction((tx) => this.other.insert(table));
    this.db.transaction((tx) => { this.db = tx; });
  }
}
function save(fixture) {
  fixture.database.transaction((tx) => fixture.repository(fixture.database).write());
  fixture["database"].transaction((tx) => fixture.repository(tx).write());
  fixture.database.transaction((fixture) => fixture.database.select());
  fixture.database.transaction((tx) => (fixture as Fixture)["database"].select());
  fixture.database.transaction((tx) => { fixture.database = tx; });
  fixture.database.transaction((tx) => {
    type Connection = typeof fixture.database;
    return () => fixture.repository(tx);
  });
}
db.transaction(tx => {
  type Schema = typeof db.schema;
  return tx as typeof db;
});`);
  assert.deepEqual(
    findings.map((item) => item.at.line),
    [3, 6, 15, 23, 26],
  );
  assert.ok(findings.every((item) => item.rule === "app/transaction" && item.review));
});

await test("call checks never expand a focused check to related files", () => {
  const checks = definePlugin({
    name: "app",
    sources: {},
    rules: defineRules({
      effects: {
        guideline: "Keep retries explicit.",
        rule: noCallsInCallback({
          of: { from: "react", names: ["useEffect"] },
          methods: ["retry"],
        }),
      },
      queries: {
        guideline: "Use the transaction.",
        rule: noReceiverInCallback({ method: "transaction" }),
      },
      order: {
        guideline: "Install the server before the router.",
        rule: requireCallOrder({
          property: "plugins",
          before: { name: "server" },
          after: { name: "router" },
        }),
      },
    }),
  });
  assert.deepEqual(
    checks.relatedFiles({
      selected: new Set(["a.ts"]),
      modules: new Map(),
      files: new Set(["a.ts", "b.ts"]),
    }),
    new Set(),
  );
});

await test("invalid definitions fail before the linter starts", () => {
  const of = { from: "react", names: ["useEffect"] };
  assert.throws(() => noCallsInCallback({ of, methods: [] }), /methods/);
  assert.throws(
    () => noCallsInCallback({ of, methods: [" "], argumentIndex: -1 }),
    /argumentIndex/,
  );
  assert.throws(() => noReceiverInCallback({ method: "" }), /method/);
  const call = { name: "plugin" };
  assert.throws(
    () => requireCallOrder({ property: "plugins", before: call, after: call }),
    /different/,
  );
});
