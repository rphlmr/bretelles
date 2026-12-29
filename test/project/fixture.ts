import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readProject, type ScanOptions } from "../../src/index.ts";
import { createFixture } from "../../src/testing.ts";

export function makeProject(files: Record<string, string>) {
  const fixture = createFixture({ files });
  const { root } = fixture;

  function write(file: string, text: string) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  function scan(options: Omit<ScanOptions, "root"> = {}) {
    return readProject({ ...options, root });
  }

  return { ...fixture, scan, write };
}

/** Two named workspaces with a root export and a subpath pattern. */
export function makeWorkspace() {
  return {
    "package.json": JSON.stringify({ workspaces: ["apps/*", "packages/*"] }),
    "packages/labels/package.json": JSON.stringify({
      name: "@studio/labels",
      type: "module",
      exports: { ".": "./src/labels/api.ts", "./details/*": "./src/labels/*.ts" },
    }),
    "packages/labels/src/labels/api.ts": "export const title = 'blue';",
    "packages/labels/src/labels/keys.ts": "export const key = 123;",
    "packages/labels/src/labels/local.ts": "export const local = 1;",
    "apps/editor/package.json": JSON.stringify({ name: "editor", type: "module" }),
    "apps/editor/src/font/use.ts": 'import "@studio/labels";',
  };
}
