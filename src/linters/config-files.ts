import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve, sep } from "node:path";
import type { PrepareInput } from "../linters.ts";
import { pathIn } from "../definitions/selection.public.ts";
import {
  configRoot,
  eslintBoundary,
  filenames,
  find,
  type ConfigFile,
  type Engine,
  type Format,
} from "./config-root.ts";
import { nativeInventory, type Context, type NativeInventory, type Runner } from "./native.ts";
import { execFileSync } from "node:child_process";

export type { ConfigFile } from "./config-root.ts";
export interface Host extends Runner {
  engine: Engine;
  flavor?: Exclude<Engine, "bun"> | undefined;
  disableNestedConfig?: boolean | undefined;
  checkRuntime?: (context: Context) => void;
  inspectTypes?: (context: Context & { files: readonly string[] }) => ReturnType<Runner["command"]>;
  printConfig?: (
    context: Context & { file: string; config: string },
  ) => ReturnType<Runner["command"]>;
  eslintFlags?: string[];
}

interface Selection {
  configs: ConfigFile[];
  format: Format | undefined;
  inventory?: NativeInventory;
  explicit?: string[];
  roots?: string[];
  checkPaths?: ((paths: readonly string[]) => void) | undefined;
}

function bunFlavor(context: Context) {
  const result = execFileSync(
    "bun",
    ["--no-install", "lint", "--no-script", "--print-config=bretelles.config.ts"],
    {
      cwd: context.root,
      env: context.env,
      encoding: "utf8",
      stdio: "pipe",
    },
  );
  const config: unknown = JSON.parse(result);

  if (config && typeof config === "object") {
    if ("linterOptions" in config) return "eslint";

    if ("categories" in config || "overrides" in config) return "oxlint";
  }

  throw new Error("Specify a Bun lint flavor to select nested configs.");
}

/** The closest native config owns a file. An extended base is part of that config. */
export function configFor(file: string, configs: readonly string[]) {
  let selected: string | undefined;

  for (const config of configs) {
    if (config === "bunfig.toml") continue;

    const prefix = config.slice(0, config.lastIndexOf("/") + 1);

    if (file.startsWith(prefix) && (!selected || prefix.length > selected.lastIndexOf("/") + 1))
      selected = config;
  }

  return selected;
}

// Include dot directories. Do not follow symlinks or scan installed packages.
// A single-file lookup only needs config files in the chain of ancestors.
function directories({
  root,
  names,
  file,
}: {
  root: string;
  names: readonly string[];
  file: string | undefined;
}) {
  const found: string[] = [];

  if (file) {
    for (let folder = posix.dirname(file); folder !== "."; folder = posix.dirname(folder)) {
      if (folder.split("/").some((part) => part === "node_modules" || part === ".git")) continue;

      if (names.some((name) => existsSync(join(root, folder, name)))) {
        found.push(folder);
        break;
      }
    }

    return found;
  }

  function visit(folder: string) {
    const entries = readdirSync(join(root, folder), { withFileTypes: true });

    if (folder && entries.some((entry) => entry.isFile() && names.includes(entry.name)))
      found.push(folder);

    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== "node_modules" && entry.name !== ".git")
        visit(posix.join(folder, entry.name));
    }
  }
  visit("");

  return found;
}

// Only inspect configuration files for the selected host, in the trusted checkout.
export function configFiles(context: Context & PrepareInput, host: Host): Selection {
  const { root, mode } = context;
  const file = mode === "rules" && context.file ? pathIn(root, context.file) : undefined;
  const { engine, flavor } = host;
  const native = mode === "rules" ? !!file : context.scope !== undefined;

  if (native) host.checkRuntime?.(context);

  const { base, toml, format } = configRoot({ context, engine, flavor, native });
  const configs = [base, toml].filter((entry) => entry !== undefined);

  if (!native) return { configs, format };

  const scope = context.scope?.map((path) => pathIn(root, path)) ?? [];
  const names = format ? filenames[format] : [...filenames.oxlint, ...filenames.eslint];
  const matches = host.disableNestedConfig ? [] : directories({ root, names, file });
  const checkPaths = !base && engine === "eslint" ? eslintBoundary(root, matches) : undefined;

  if (file) checkPaths?.([file]);

  // With only bunfig.toml or package defaults, Bun can choose either format.
  const kind = format ?? bunFlavor(context);

  if (!matches.length && !file) return { configs, checkPaths, format: kind };

  const explicit = kind === "eslint" ? scope : [];
  // An explicit ESLint path can have its own config inside a globally ignored
  // directory. Bun needs that config's root for additional reporters.
  const roots = new Set<string>();

  if (engine === "bun" && explicit.length) {
    for (const path of explicit) {
      // The traversal lists parents before their descendants. Opening the nearest
      // config also includes the files that could report on this explicit path.
      const owner = matches.findLast((dir) => path === dir || path.startsWith(`${dir}/`));

      if (owner) roots.add(owner);
    }
  }

  const paths = file
    ? [file]
    : explicit.length
      ? [...new Set([".", ...explicit.filter(Boolean), ...roots])]
      : [];
  const inventory = host.listFiles
    ? nativeInventory(host, { ...context, paths, explicit: kind === "oxlint" ? scope : [] })
    : undefined;

  if (file && inventory && !inventory.files.includes(file))
    return { configs: [], inventory, format: kind };

  for (const dir of matches) {
    if (inventory && !inventory.files.some((path) => path.startsWith(`${dir}/`))) continue;

    const nested = find(join(root, dir), kind);

    if (!nested) continue;

    if (file)
      return {
        configs: toml ? [nested, toml] : [nested],
        format: kind,
        ...(inventory && { inventory }),
      };

    configs.push(nested);
  }

  return {
    configs,
    checkPaths,
    format: kind,
    explicit,
    roots: [...roots],
    ...(inventory && { inventory }),
  };
}

interface NativeIgnores {
  normalizeSync(): NativeIgnores;
  isDirectoryIgnored(path: string): boolean;
}

// ESLint has no --list-files. Use the config array implementation from the
// project's ESLint to check global directory ignores before importing a child.
export function eslintIgnores(file: string, sections: unknown[]) {
  const require = createRequire(resolve("package.json"));
  const {
    ConfigArray,
  }: { ConfigArray: new (configs: unknown[], options: { basePath: string }) => NativeIgnores } =
    createRequire(require.resolve("eslint"))("@eslint/config-array");
  const basePath = dirname(file);
  const config = new ConfigArray(sections, { basePath }).normalizeSync();

  return (child: string) =>
    child.startsWith(basePath + sep) && config.isDirectoryIgnored(dirname(child));
}
