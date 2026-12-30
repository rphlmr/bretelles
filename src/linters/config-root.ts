import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join } from "node:path";
import {
  oxlintConfig,
  oxlintConfigs,
  readJsonConfig,
} from "../definitions/oxlint-config.public.ts";
import { pathIn } from "../definitions/selection.public.ts";
import { isRecord } from "../engine/config/validation.public.ts";
import { contains } from "../engine/ownership/contract.public.ts";
import type { Context } from "./native.ts";

export type Format = "eslint" | "oxlint";
export type Engine = Format | "bun";
export interface ConfigFile {
  kind: Engine;
  path: string;
}

export const filenames = {
  oxlint: oxlintConfigs,
  eslint: ["js", "mjs", "cjs", "ts", "mts", "cts"].map((ext) => `eslint.config.${ext}`),
  bun: ["bunfig.toml"],
};

export function find<K extends Engine>(root: string, kind: K) {
  const name =
    kind === "oxlint"
      ? oxlintConfig(root)
      : filenames[kind].find((file) => existsSync(join(root, file)));

  return name ? { kind, path: join(root, name) } : undefined;
}

function parentConfig(root: string, lookup: (directory: string) => string | undefined) {
  for (let dir = dirname(root); dir !== root; dir = dirname(dir)) {
    const path = lookup(dir);

    if (path) return path;

    if (dirname(dir) === dir) break;
  }

  return;
}

function outside(root: string, file: string) {
  return new Error(
    `Lint config ${file} is outside this checkout. Run Bretelles from ${dirname(file)} or add a local config in ${root}.`,
  );
}

// ESLint alone can prove that every requested path has a nearer flat config.
// Validate the final command paths too, including any extra incoming reporters.
export function eslintBoundary(root: string, local: readonly string[]) {
  const config = parentConfig(root, (dir) => find(dir, "eslint")?.path);

  if (!config) return;

  return (paths: readonly string[]) => {
    if (
      paths.length &&
      paths.every((path) => local.some((dir) => contains(dir, pathIn(root, path))))
    )
      return;

    throw outside(root, config);
  };
}

// Bun also searches for legacy ESLint configs. They can extend an executable
// parent even when an .eslintrc exists inside the checkout.
function legacy(dir: string) {
  for (const suffix of ["", ".js", ".cjs", ".json", ".yaml", ".yml"]) {
    const file = join(dir, `.eslintrc${suffix}`);

    if (existsSync(file)) return file;
  }

  const manifest = join(dir, "package.json");
  const data = existsSync(manifest) && readJsonConfig(manifest);

  return isRecord(data) && data.eslintConfig ? manifest : undefined;
}

// Parse only data with the host's own TOML parser. No application preloads
// should run while deciding whether this config is inside the checkout.
function bunSettings({ root, env }: Context, local?: ConfigFile) {
  const path = local?.path ?? parentConfig(root, (dir) => find(dir, "bun")?.path);

  if (!path) return;

  const data: unknown = JSON.parse(
    execFileSync(
      "bun",
      [
        "--no-install",
        "--no-env-file",
        `--config=${devNull}`,
        "--print",
        "JSON.stringify(Bun.TOML.parse(await Bun.stdin.text()).lint ?? null)",
      ],
      { cwd: root, env, input: readFileSync(path), encoding: "utf8", stdio: "pipe" },
    ),
  );

  if (!isRecord(data)) return;

  if (!local) throw outside(root, path);

  return data.flavor === "eslint" || data.flavor === "oxlint" ? data.flavor : undefined;
}

export function configRoot({
  context,
  engine,
  flavor,
  native,
}: {
  context: Context;
  engine: Engine;
  flavor: Format | undefined;
  native: boolean;
}) {
  const { root } = context;
  const toml = engine === "bun" ? find(root, "bun") : undefined;
  const selected = engine === "bun" ? (flavor ?? (toml && bunSettings(context, toml))) : engine;
  const oxlint = selected !== "eslint" ? find(root, "oxlint") : undefined;

  // Bun auto can choose an ancestor Oxlint config ahead of a local ESLint
  // config. Both hosts can execute it as early as the first file listing.
  if (native && engine === "bun" && !toml) bunSettings(context);

  if (native && selected !== "eslint" && !oxlint) {
    const external = parentConfig(root, (dir) => find(dir, "oxlint")?.path);

    if (external) throw outside(root, external);
  }

  const base = oxlint ?? (selected !== "oxlint" ? find(root, "eslint") : undefined);

  if (native && engine === "bun" && selected !== "oxlint" && !base) {
    const local = legacy(root);

    if (local)
      throw new Error(`Bun found ${local}. Use an ESLint flat config or select the Oxlint flavor.`);

    const external = parentConfig(root, (dir) => find(dir, "eslint")?.path ?? legacy(dir));

    if (external) throw outside(root, external);
  }

  return { base, toml, format: base?.kind ?? selected };
}
