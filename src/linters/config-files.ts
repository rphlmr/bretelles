import { existsSync, globSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { listNativeFiles, type Context, type Runner } from "./native.ts";

type Engine = "oxlint" | "eslint" | "bun";
export interface Host extends Runner {
  engine: Engine;
  flavor?: Exclude<Engine, "bun"> | undefined;
  disableNestedConfig?: boolean | undefined;
  checkRuntime?: (context: Context) => void;
}

export interface ConfigFile {
  kind: Engine;
  path: string;
}

const extensions = ["js", "mjs", "cjs", "ts", "mts", "cts"];
const filenames = {
  oxlint: [".oxlintrc.json", ".oxlintrc.jsonc", ...extensions.map((ext) => `oxlint.config.${ext}`)],
  eslint: extensions.map((ext) => `eslint.config.${ext}`),
  bun: ["bunfig.toml"],
};

function find(root: string, kind: Engine) {
  const path = filenames[kind].map((name) => join(root, name)).find((file) => existsSync(file));
  return path ? { kind, path } : undefined;
}

interface Selection {
  configs: ConfigFile[];
  inventory?: string[];
}

// Only inspect configuration files for the selected host. In particular, never
// walk a foreign --root or discover plugins in dependencies and ignored packages.
export function configFiles(context: Context & { mode: "check" | "rules" }, host: Host): Selection {
  const { root, mode } = context;
  const { engine, flavor } = host;
  const base =
    engine !== "bun"
      ? find(root, engine)
      : flavor
        ? find(root, flavor)
        : (find(root, "oxlint") ?? find(root, "eslint"));
  const configs = [base, engine === "bun" ? find(root, "bun") : undefined].filter(
    (file) => file !== undefined,
  );

  if (mode === "rules") return { configs };

  host.checkRuntime?.(context);

  if (host.disableNestedConfig) return { configs };

  const kind = base?.kind ?? flavor ?? (engine === "bun" ? "eslint" : engine);
  const names = filenames[kind];
  const matches = globSync(`*/**/{${names.join(",")}}`, {
    cwd: root,
    exclude: ["**/node_modules", "**/.git"],
  });

  if (!matches.length) return { configs };

  const inventory = host.listFiles ? listNativeFiles(host, context) : undefined;
  const directories = new Set(matches.map((file) => dirname(file)));

  for (const dir of [...directories].toSorted((a, b) => a.length - b.length)) {
    const prefix = `${dir.split(sep).join("/")}/`;

    if (inventory && !inventory.some((file) => file.startsWith(prefix))) continue;

    const config = find(join(root, dir), kind);

    if (config) configs.push(config);
  }

  return { configs, ...(inventory && { inventory }) };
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
