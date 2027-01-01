import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { makeProject } from "../../test/project/fixture.ts";
import { defineProject, defineRules, files, imports } from "../index.ts";
import { electronIpc, react } from "../presets.ts";

const transport = "src/desktop/transport.ts";
const binding = "src/renderer/binding.ts";
const entry = "src/features/orders/list.public.ts";
const db = "src/features/orders/sql.ts";
const base = {
  presets: [
    electronIpc({ under: ["src/desktop", "src/renderer"], ipcRenderer: [transport] }),
    react({ from: files({ except: [binding] }) }),
  ],
};
const original = defineProject(base);
const project = defineProject({
  ...base,
  rules: [
    defineRules("forbid-import", {
      "orders/no-query": {
        from: files({ role: "entry" }),
        target: imports({ to: db, forwards: true }),
        message: "Return an order snapshot.",
      },
      "app/no-raw-adapter": {
        target: imports({
          anyOf: [
            { packages: ["electron"], forwards: ["ipcRenderer"] },
            { packages: ["react"], forwards: ["useEffect"] },
          ],
        }),
        message: "Expose a business operation.",
      },
    }),
  ],
});

await describe("unchanged value exports", async () => {
  await it("distinguishes a projection from an imported reference in a public object literal", () => {
    const use = 'import {query as read} from "./sql.ts";';
    using fixture = makeProject({
      [db]: 'export const query=()=>({id:"a", dbRevision:7});',
      [entry]: "",
    });
    const options = { root: fixture.root };
    for (const body of [
      "export const api={read};",
      "export default {query:read};",
      'export const api=({["handle"]:read} as const);',
      "export const alias=read;",
      'export {query as queryDb} from "./sql.ts";',
    ]) {
      fixture.write(entry, `${use}\n${body}`);
      const report = project.inspect(options);
      assert.equal(
        report.issues.filter((i) => "ruleId" in i && i.ruleId === "orders/no-query").length,
        1,
        body,
      );
      assert.deepEqual(
        report.dependencies.flatMap((edge) => edge.forwarded ?? []),
        ["query"],
      );
      if (body.includes("api=") || body.startsWith("export default"))
        assert.deepEqual(original.inspect(options).issues, []);
    }
    for (const body of [
      "export const api={list(){return {id:read().id}}};",
      "export default {list:()=>read().id};",
      "export const api={id:read().id};",
      "export const api={label:read.name};",
      "let current=read; current=()=>({id:'b'}); export const api={current};",
      "export const api={...read};",
      "const internal={read}; export const list=()=>internal.read().id;",
    ]) {
      fixture.write(entry, `${use}\n${body}`);
      assert.deepEqual(project.inspect(options).issues, [], body);
    }
  });

  await it("restricts the imported name across re-exports, renamed bindings and namespaces in an approved adapter", () => {
    using fixture = makeProject({ [transport]: "", [binding]: "" });
    const options = { root: fixture.root };
    for (const text of [
      'export {ipcRenderer as bridge} from "electron";',
      'export {ipcRenderer as port} from "electron";',
      'import {ipcRenderer as bus} from "electron"; export const api={send:bus};',
      'import {ipcRenderer as bus} from "electron"; const bridge=bus; export {bridge as port};',
    ]) {
      fixture.write(transport, text);
      assert.deepEqual(original.inspect(options).issues, []);
      const { issues } = project.inspect(options);
      assert.deepEqual(
        issues.map((i) => "ruleId" in i && i.ruleId),
        ["app/no-raw-adapter"],
      );
    }
    fixture.write(
      transport,
      'import {ipcRenderer as bus} from "electron"; export const list=()=>bus.invoke("orders");',
    );
    fixture.write(binding, 'export {useEffect as effect} from "react";');
    assert.deepEqual(original.inspect(options).issues, []);
    const check = () => project.inspect(options).issues;
    assert.deepEqual(
      check().map((i) => i.file),
      [binding],
    );
    fixture.write(
      binding,
      'import * as hooks from "react"; export default {start:hooks.useEffect};',
    );
    assert.deepEqual(
      check().map((i) => i.file),
      [binding],
    );
    fixture.write(
      binding,
      'import {useEffect as effect} from "react"; export const useOrders=()=>effect(()=>{},[]);',
    );
    assert.deepEqual(check(), []);
    fixture.write(
      binding,
      'import {useEffect, useMemo} from "react"; export const api={useMemo}; export const useOrders=()=>useEffect(()=>{},[]);',
    );
    assert.deepEqual(check(), []);
    fixture.write(binding, 'export * from "react";');
    assert.deepEqual(
      check().map((i) => i.file),
      [binding],
    );
    fixture.write(binding, 'export type {useEffect} from "react";');
    assert.deepEqual(check(), []);
  });
});
