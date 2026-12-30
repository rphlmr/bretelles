import { capture, maxResponseBytes } from "../definitions/output.public.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { readSnapshot } from "../plugin/snapshot.public.ts";
import { collectPlugins, describePlugins } from "./plugins.ts";
import { configFiles, type ConfigFile, type Host } from "./config-files.ts";
import type { Format } from "./config-root.ts";
import type { Context } from "./native.ts";
import type { PrepareInput } from "../linters.ts";

export type { Host } from "./config-files.ts";

async function inspect({
  configs,
  plan,
  strict,
  explicit,
  format,
}: {
  configs: ConfigFile[];
  plan: boolean;
  strict: boolean;
  explicit?: string[];
  format?: Format;
}) {
  const entries = await collectPlugins({ configs, explicit, format, strict });
  const { plans, ...catalog } = describePlugins(entries);

  if (!plan) return catalog;

  const snapshot = readSnapshot(process.cwd());

  if (!snapshot) throw new Error("Missing project snapshot for native file selection.");

  const files = new Set<string>();
  // A reporter list is an optimization. Fall back to native discovery before
  // serializing an oversized list, without dropping any plugin metadata.
  let bytes = Buffer.byteLength(JSON.stringify({ ...catalog, files: [] }));

  for (const select of plans) {
    const related = select(snapshot.project);

    if (!related) return catalog;

    for (const file of related) {
      if (files.has(file)) continue;

      bytes += Buffer.byteLength(JSON.stringify(file)) + 1;

      if (bytes > maxResponseBytes) return catalog;

      files.add(file);
    }
  }

  return { ...catalog, files: [...files] };
}

// A fresh host handles async configs, plugin imports and Bun's TOML loader. A separate
// descriptor keeps any console output from project code out of the protocol.
if (import.meta.main) {
  // The loaded config may itself import this adapter. Finish module evaluation first.
  void inspect(JSON.parse(readFileSync(0, "utf8"))).then((result) => {
    writeFileSync(3, JSON.stringify(result));
  });
}

type Description = Omit<ReturnType<typeof describePlugins>, "plans"> & { files?: string[] };

export function discover(context: Context & PrepareInput, host: Host) {
  const {
    configs,
    format,
    inventory,
    explicit,
    roots = [],
    checkPaths,
  } = configFiles(context, host);
  const bun = host.engine === "bun";

  function read(env: Context["env"], plan: boolean): Description {
    if (!configs.length)
      return {
        guidance: [],
        sources: [],
        configFiles: [],
        declarations: [],
        clientProcessors: {},
        warningLimit: undefined,
        respectEslintDisableDirectives: true,
        traversal: [],
        conflicts: [],
      };

    using child = capture({
      program: bun ? "bun" : process.execPath,
      args: [bun ? "--no-install" : "--experimental-import-meta-resolve", import.meta.filename],
      root: context.root,
      env,
      descriptor: 3,
      input: JSON.stringify({ configs, plan, explicit, format, strict: context.strict ?? false }),
    });

    if (child.error) throw child.error;

    const data = child.text(
      `${host.engine} plugin catalog`,
      "Reduce the number or size of registered plugin guidelines.",
    );

    if (child.status !== 0 || !data)
      throw new Error(`Could not load ${host.engine} plugins. ${child.stderr.trim()}`);

    return JSON.parse(data);
  }

  const metadata = read(context.env, false);

  return {
    ...metadata,
    checkPaths,
    format,
    traversal: [
      ...metadata.traversal,
      ...roots.map((directory) => ({ directory, reopened: true })),
    ],
    inventory,
    relatedFiles(env: Context["env"]) {
      const { files, ...current } = read(env, true);
      // A conditional config can change between loads. Only narrow a known, stable set.
      return files && isDeepStrictEqual(current, metadata) ? new Set(files) : undefined;
    },
  };
}
