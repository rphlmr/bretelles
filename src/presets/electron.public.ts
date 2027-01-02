import { z } from "zod";
import { DirectoriesSchema, SourceFileSchema, underDirectory } from "../definitions/contract.ts";
import { restrictImports } from "../definitions/rules.public.ts";
import { imports } from "../definitions/selectors.public.ts";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { definePreset } from "../plugins.ts";

export interface ElectronIpcOptions {
  /** Desktop source roots. Ownership grants are exact project-relative paths inside these roots. */
  readonly under: string | readonly string[];
  /** Match protected names on any runtime statement, including inline type specifiers. */
  readonly includeInlineTypes?: boolean;
  /** Main process files that can register IPC handlers. */
  readonly ipcMain?: readonly string[];
  /** Preload files that can expose the typed bridge. */
  readonly contextBridge?: readonly string[];
  /** Transport files that can invoke IPC. */
  readonly ipcRenderer?: readonly string[];
}

const owners = z.array(SourceFileSchema).readonly().default([]);
const OptionsSchema = z.strictObject({
  under: DirectoriesSchema,
  includeInlineTypes: z.boolean().exactOptional(),
  ipcMain: owners,
  contextBridge: owners,
  ipcRenderer: owners,
});

/** Grant named Electron IPC imports to specific runtime files. Omitted grants stay closed. */
export function electronIpc(options: ElectronIpcOptions) {
  const { under, includeInlineTypes, ...grants } = parseDefinition(OptionsSchema, options);
  const inside = underDirectory(under);
  const target = imports({ packages: ["electron"] });

  function grant(member: keyof typeof grants, message: string) {
    const except = grants[member];
    for (const file of except) {
      if (!inside(file))
        throw new Error(`The ${member} owner "${file}" is outside the desktop roots.`);
    }
    return {
      target,
      members: [member],
      ...(includeInlineTypes && { includeInlineTypes }),
      ...(except.length && { except }),
      message,
    };
  }

  return definePreset({
    rules: [
      restrictImports(
        { under, phase: "runtime" },
        {
          "electron/named": {
            target,
            members: ["default"],
            message: "Use named Electron imports so IPC grants can be checked individually.",
          },
          "electron/main": grant(
            "ipcMain",
            "Register IPC handlers in the main transport. Use named Electron imports.",
          ),
          "electron/bridge": grant(
            "contextBridge",
            "Expose the typed API in the preload bridge. Use named Electron imports.",
          ),
          "electron/renderer": grant(
            "ipcRenderer",
            "Invoke IPC in the preload transport. Call its typed API from the renderer.",
          ),
        },
      ),
    ],
  });
}
