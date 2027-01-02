import assert from "node:assert/strict";
import { test } from "node:test";
import { defineProject } from "./index.ts";
import { electronIpc } from "./presets.ts";
import { testProject } from "./testing.ts";

const under = "src/desktop";
const main = "src/desktop/main/channels.ts";
const bridge = "src/desktop/preload/bridge.ts";
const transport = "src/desktop/preload/transport.ts";
const view = "src/desktop/renderer/orders.ts";
const ipc = electronIpc({
  under,
  ipcMain: [main],
  contextBridge: [bridge],
  ipcRenderer: [transport],
});

testProject(defineProject({ presets: [ipc] }), {
  name: "Electron IPC capabilities stay with their declared owners, including aliases and subpaths",
  valid: [
    {
      [main]: 'import { ipcMain, BrowserWindow } from "electron/main";',
      [bridge]: 'import { contextBridge } from "electron";',
      [transport]: 'import { ipcRenderer as ipc } from "electron/renderer";',
      [view]: 'import type { IpcRenderer } from "electron"; import { shell } from "electron";',
    },
  ],
  invalid: [
    {
      files: {
        [main]: 'import { contextBridge } from "electron";',
        [bridge]: 'import { ipcRenderer as ipc } from "electron/renderer";',
        [view]: [
          'import { ipcMain } from "electron";',
          'import * as electron from "electron"; electron.ipcRenderer.send("orders");',
          'import host from "electron";',
          'const { ipcRenderer: send } = require("electron");',
          'const transport = import("electron");',
        ].join("\n"),
      },
      at: [
        { file: main, line: 1, code: "restricted_import", ruleId: "electron/bridge" },
        { file: bridge, line: 1, code: "restricted_import", ruleId: "electron/renderer" },
        { file: view, line: 1, code: "restricted_import", ruleId: "electron/main" },
        { file: view, line: 2, code: "restricted_import", ruleId: "electron/renderer" },
        { file: view, line: 3, code: "restricted_import", ruleId: "electron/named" },
        { file: view, line: 4, code: "restricted_import", ruleId: "electron/named" },
        { file: view, line: 5, code: "restricted_import", ruleId: "electron/named" },
      ],
    },
  ],
});

testProject(defineProject({ presets: [electronIpc({ under })] }), {
  name: "unspecified IPC grants are closed in the desktop roots",
  valid: [
    {
      [view]: 'import type { ipcMain } from "electron"; import {type ipcRenderer} from "electron";',
    },
  ],
  invalid: [
    {
      files: { [main]: 'import { ipcMain } from "electron";' },
      at: [{ file: main, line: 1, code: "restricted_import", ruleId: "electron/main" }],
    },
  ],
});

const inlineBridge = 'import { type contextBridge as typed, shell } from "electron";';
testProject(
  defineProject({
    presets: [electronIpc({ under, contextBridge: [bridge], includeInlineTypes: true })],
  }),
  {
    name: "inline type restrictions follow the exact runtime IPC grants",
    valid: [
      {
        [bridge]: inlineBridge,
        [view]:
          'import type {contextBridge} from "electron"; import { shell, type IpcRenderer } from "electron";',
      },
    ],
    invalid: [
      {
        files: { [view]: inlineBridge, [bridge]: 'export { type ipcMain } from "electron/main";' },
        at: [
          { file: bridge, line: 1, code: "restricted_import", ruleId: "electron/main" },
          { file: view, line: 1, code: "restricted_import", ruleId: "electron/bridge" },
        ],
      },
    ],
  },
);

await test("a grant outside the desktop roots cannot silently authorize another product", () => {
  assert.throws(() => electronIpc({ under, ipcMain: ["src/other/main.ts"] }), /outside/);
});
