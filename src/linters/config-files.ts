import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve, sep } from "node:path";
import type { PrepareInput } from "../linters.ts";
import { pathIn } from "../definitions/selection.public.ts";
import { contains } from "../engine/ownership/contract.public.ts";
import { listNativeFiles, type Context, type Runner } from "./native.ts";
import { execFileSync } from "node:child_process";
import { oxlintConfig, oxlintConfigs } from "../definitions/oxlint-config.public.ts";

type Engine = "oxlint" | "eslint" | "bun";
export interface Host extends Runner {
  engine: Engine;
  flavor?: Exclude<Engine, "bun"> | undefined;
  disableNestedConfig?: boolean | undefined;
  checkRuntime?: (context: Context) => void;
  printConfig?: (
    context: Context & { file: string; config: string },
  ) => ReturnType<Runner["command"]>;
  eslintFlags?: string[];
}

export interface ConfigFile {
  kind: Engine;
  path: string;
}

const extensions = ["js", "mjs", "cjs", "ts", "mts", "cts"];
const filenames = {
  oxlint: oxlintConfigs,
  eslint: extensions.map((ext) => `eslint.config.${ext}`),
  bun: ["bunfig.toml"],
};

function find(root: string, kind: Engine) {
  const name =
    kind === "oxlint"
      ? oxlintConfig(root)
      : filenames[kind].find((file) => existsSync(join(root, file)));
  return name ? { kind, path: join(root, name) } : undefined;
}

interface Selection {
  configs: ConfigFile[];
  inventory?: string[];
  explicit?: string[];
  roots?: string[];
  checkPaths?: ((paths: readonly string[]) => void) | undefined;
}

// ESLint can load config above cwd. The plugin catalog and its shared index
// are scoped to this checkout, so stop before an undiscovered config executes.
function externalESLint(root: string, local: readonly string[]) {
  for (let dir = dirname(root); dir !== root; dir = dirname(dir)) {
    const config = find(dir, "eslint");

    if (config)
      return (paths: readonly string[]) => {
        if (
          paths.length &&
          paths.every((path) => local.some((folder) => contains(folder, pathIn(root, path))))
        )
          return;

        throw new Error(
          `ESLint config ${config.path} is outside this checkout. Run Bretelles from ${dirname(config.path)} or re-export the config in ${root}.`,
        );
      };

    if (dirname(dir) === dir) break;
  }

  return;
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
  const base =
    engine !== "bun"
      ? find(root, engine)
      : flavor
        ? find(root, flavor)
        : (find(root, "oxlint") ?? find(root, "eslint"));
  const toml = engine === "bun" ? find(root, "bun") : undefined;
  const configs = [base, toml].filter((entry) => entry !== undefined);

  if (mode === "inspect" || (mode === "rules" && !file)) return { configs };

  host.checkRuntime?.(context);
  const scope =
    mode === "check" || mode === "discover" ? context.scope.map((path) => pathIn(root, path)) : [];
  const format = base?.kind ?? flavor ?? (engine === "bun" ? undefined : engine);
  const names = format ? filenames[format] : [...filenames.oxlint, ...filenames.eslint];
  const matches = host.disableNestedConfig ? [] : directories({ root, names, file });
  const checkPaths = !base && format !== "oxlint" ? externalESLint(root, matches) : undefined;

  // Bun can consult a parent even when listing a file under a local config.
  if (engine === "bun") checkPaths?.([]);
  else if (file) checkPaths?.([file]);

  if (!matches.length && !file) return { configs, checkPaths };

  const kind = format ?? bunFlavor(context);
  const explicit = kind === "eslint" ? scope : [];
  // An explicit ESLint path can have its own config inside a globally ignored
  // directory. Oxlint keeps its normal inventory even for explicit paths.
  const roots = new Set<string>();

  if (engine === "bun" && explicit.length) {
    for (const path of explicit) {
      // The traversal lists parents before their descendants. Opening the nearest
      // config also includes the files that could report on this explicit path.
      const owner = matches.findLast((dir) => path === dir || path.startsWith(`${dir}/`));

      if (owner) roots.add(owner);
    }
  }

  const paths =
    kind === "eslint" && file
      ? [file]
      : explicit.length
        ? [...new Set([".", ...explicit.filter(Boolean), ...roots])]
        : [];
  const inventory = host.listFiles ? listNativeFiles(host, { ...context, paths }) : undefined;

  if (file && inventory && !inventory.includes(file)) return { configs: [], inventory };

  for (const dir of matches) {
    if (inventory && !inventory.some((path) => path.startsWith(`${dir}/`))) continue;

    const nested = find(join(root, dir), kind);

    if (!nested) continue;

    if (file) return { configs: toml ? [nested, toml] : [nested], ...(inventory && { inventory }) };

    configs.push(nested);
  }

  return { configs, checkPaths, explicit, roots: [...roots], ...(inventory && { inventory }) };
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
