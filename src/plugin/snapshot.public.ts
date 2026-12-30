import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import type { PluginModule, PluginProject } from "./modules.public.ts";
import type { SharedProject } from "../linters.ts";
import { encodeCollection, decodeCollection } from "./snapshot-json.ts";

const key = "BRETELLES_PLUGIN_SNAPSHOT";

interface Snapshot extends SharedProject {
  readonly root: string;
  readonly focused: boolean;
}

export type SnapshotFormat = "v8" | "json";

// Only data crosses the process boundary. The native rule decides what constitutes a violation.
export function snapshotProject(project: PluginProject): PluginProject {
  const modules = new Map<string, PluginModule>();

  for (const [file, module] of project.modules) {
    const {
      dependencies,
      forwards,
      declarations,
      values,
      chains,
      directExports,
      aliases,
      signatures,
      globals,
    } = module;
    // Local syntax like object properties and comments belongs to the native visitor.
    modules.set(file, {
      file,
      dependencies,
      forwards,
      declarations,
      values,
      chains,
      ...(module.component && { component: module.component }),
      ...(directExports && { directExports }),
      ...(aliases && { aliases }),
      ...(signatures && { signatures }),
      ...(globals && { globals }),
    });
  }

  const { files, selected, sources, selectedConsumers, additionalImports } = project;

  return {
    files,
    selected,
    modules,
    ...(sources && { sources }),
    ...(selectedConsumers && { selectedConsumers }),
    ...(additionalImports && { additionalImports }),
  };
}

export function shareSnapshot(snapshot: Snapshot, format: SnapshotFormat) {
  const project = snapshotProject(snapshot.project);
  const dir = mkdtempDisposableSync(join(tmpdir(), "bretelles-"));

  try {
    const path = join(dir.path, `project.${format}`);
    const data = { ...snapshot, project };
    const payload = format === "json" ? JSON.stringify(data, encodeCollection) : serialize(data);
    writeFileSync(path, payload, { mode: 0o600 });
    return {
      project,
      env: { [key]: path },
      incoming: join(dir.path, "incoming.jsonl"),
      visits: join(dir.path, "visits.jsonl"),
      [Symbol.dispose]: () => dir.remove(),
    };
  } catch (error) {
    dir.remove();
    throw error;
  }
}

export function readSnapshot(root: string): Snapshot | undefined {
  const path = process.env[key];

  if (!path) return;

  if (path === "disabled")
    throw new Error(
      "An indexed plugin rule became active after configuration discovery. Declare its activation in the native config.",
    );

  const data: Snapshot = path.endsWith(".json")
    ? JSON.parse(readFileSync(path, "utf8"), decodeCollection)
    : deserialize(readFileSync(path));

  if (data.root !== root) throw new Error("The shared lint project belongs to a different root.");

  return data;
}
