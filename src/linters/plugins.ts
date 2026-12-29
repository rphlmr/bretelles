import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse, type ParseError } from "jsonc-parser";
import type { SourceOptions } from "../engine/scan.public.ts";
import { pluginMetadata, type ScopedPlugin } from "../plugin/scope.public.ts";
import type { Guidance } from "../linters.ts";
import { eslintIgnores, type ConfigFile } from "./config-files.ts";

interface Registration extends ScopedPlugin {
  meta: { name: string };
  guidelines: Record<string, { guideline: string }>;
  [pluginMetadata]: { sources?: SourceOptions };
}

function isBretellesPlugin(value: unknown): value is Registration {
  return typeof value === "object" && !!value && Object.hasOwn(value, pluginMetadata);
}

// Oxlint and Bun shorten package-style names. A configured alias always wins.
function nativeName(name: string) {
  return name
    .replace(/\/(?:eslint|oxlint)-plugin$/, "")
    .replace(/(^|\/)(?:eslint|oxlint)-plugin-/, "$1");
}

function readConfig(path: string) {
  const errors: ParseError[] = [];
  const data: unknown = parse(readFileSync(path, "utf8"), errors, { allowTrailingComma: true });

  if (errors.length) throw new Error(`Invalid JSON in ${path}.`);

  return data;
}

type Specifier = string | { name: string; specifier: string };
type Section = {
  plugins?: Record<string, unknown> | Specifier[];
  jsPlugins?: Specifier[];
  extends?: (string | Section)[];
  overrides?: Section[];
  lint?: Section;
};

// Inspect native declarations only. Importing a helper in a config is not registration.
export async function collectPlugins(configs: ConfigFile[]) {
  const entries = new Map<Registration, Set<string>>();
  const seen = new Set<string>();
  const checkChildren =
    !process.versions.bun && configs.filter((file) => file.kind === "eslint").length > 1;
  const ignored: ((file: string) => boolean)[] = [];

  function add(value: unknown, alias?: string) {
    if (!isBretellesPlugin(value)) return;

    const aliases = entries.get(value) ?? new Set<string>();
    aliases.add(alias ?? nativeName(value.meta.name));
    entries.set(value, aliases);
  }

  async function load(entry: Specifier, path: string) {
    const { specifier, name } =
      typeof entry === "string" ? { specifier: entry, name: undefined } : entry;
    const url = isAbsolute(specifier)
      ? pathToFileURL(specifier).href
      : import.meta.resolve(specifier, pathToFileURL(path).href);
    const module = await import(url);
    add(module.default ?? module, name);
  }

  async function section(config: Section, file: ConfigFile) {
    const { kind, path } = file;

    if (kind === "bun") {
      const list = config.lint?.plugins;

      if (Array.isArray(list)) for (const item of list) await load(item, path);

      return;
    }

    for (const base of config.extends ?? []) {
      if (typeof base !== "string") await section(base, file);
      else if (kind === "oxlint") await visit({ kind, path: resolve(dirname(path), base) });
    }

    if (kind === "eslint") {
      for (const [name, value] of Object.entries(config.plugins ?? {})) add(value, name);
    } else {
      for (const item of config.jsPlugins ?? []) await load(item, path);
    }

    for (const override of config.overrides ?? []) await section(override, file);
  }

  async function visit(file: ConfigFile) {
    if (seen.has(file.path) || ignored.some((skips) => skips(file.path))) return;

    seen.add(file.path);
    const config = /\.jsonc?$/.test(file.path)
      ? readConfig(file.path)
      : (await import(pathToFileURL(file.path).href)).default;
    const sections = [await config].flat(Infinity);

    if (checkChildren) ignored.push(eslintIgnores(file.path, sections));

    for (const item of sections) if (item) await section(item, file);
  }

  for (const file of configs) await visit(file);

  return entries;
}

export function describePlugins(entries: ReadonlyMap<Registration, ReadonlySet<string>>) {
  const guidance: Guidance[] = [];
  const sources: SourceOptions[] = [];

  for (const [plugin, aliases] of entries) {
    const options = plugin[pluginMetadata].sources;

    if (options) sources.push(options);

    for (const name of aliases) {
      for (const [id, { guideline }] of Object.entries(plugin.guidelines)) {
        const rule = id.slice(plugin.meta.name.length + 1);
        guidance.push({ name: `${name}/${rule}`, guideline });
      }
    }
  }

  return { guidance, sources };
}
