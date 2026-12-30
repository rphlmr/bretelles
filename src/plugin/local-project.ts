import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { nodeEnvironment } from "../definitions/node.public.ts";
import type { SourceOptions } from "../engine/scan.public.ts";
import type { Format } from "../formats/contract.public.ts";
import { readProject } from "../project.ts";
import type { PluginProject } from "./modules.public.ts";
import { decodeCollection, encodeCollection } from "./snapshot-json.ts";
import { snapshotProject } from "./snapshot.public.ts";

type Selection = SourceOptions & { readonly formats: readonly Format[] };

// Direct bun lint has no Bretelles parent. Only the synchronous TypeScript scan needs Node.
if (import.meta.main) {
  const sources: Selection = JSON.parse(readFileSync(0, "utf8"));
  const project = readProject({ ...sources, root: process.cwd() });
  process.stdout.write(JSON.stringify(snapshotProject(project), encodeCollection));
}

export function localProject(root: string, sources: Selection): PluginProject {
  if (!process.versions.bun) return snapshotProject(readProject({ ...sources, root }));

  const data = execFileSync("node", [import.meta.filename], {
    cwd: root,
    env: nodeEnvironment(),
    encoding: "utf8",
    input: JSON.stringify(sources),
    maxBuffer: 256 * 1024 * 1024,
    stdio: "pipe",
  });

  return JSON.parse(data, decodeCollection);
}
