import { dirname, isAbsolute, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readJsonConfig } from "../definitions/oxlint-config.public.ts";
import type { SourceOptions } from "../engine/scan.public.ts";
import { pluginMetadata, type ScopedPlugin } from "../plugin/scope.public.ts";
import type { Guidance } from "../linters.ts";
import { configFor, eslintIgnores, type ConfigFile } from "./config-files.ts";
import { nativeName } from "../plugin/plugin-name.public.ts";
import { pathIn } from "../definitions/selection.public.ts";
import { level, type Level } from "./levels.ts";
import { bundledPlugin } from "./bun-plugins.ts";
import type { Format } from "./config-root.ts";
import { patterns, type Override } from "./overrides.ts";
import { bunAstroProcessors, type ProcessorCandidate } from "./astro-processors.ts";

interface Registration extends ScopedPlugin {
  meta: { name: string };
  guidelines: Record<string, { guideline: string }>;
  [pluginMetadata]: {
    sources?: SourceOptions;
    indexed: readonly string[];
    importRules?: readonly string[];
    plan: (active: ReadonlySet<string>) => ScopedPlugin["relatedFiles"];
  };
}

export function isBretellesPlugin(value: unknown): value is Registration {
  if (typeof value !== "object" || !value) return false;

  if (Object.hasOwn(value, pluginMetadata)) return true;

  if (Object.hasOwn(value, Symbol.for("bretelles.plugin.v1")))
    throw new Error(
      "Incompatible Bretelles plugin. Rebuild the plugin against the installed Bretelles SDK.",
    );

  return false;
}

interface RootOptions {
  respectEslintDisableDirectives?: boolean;
  denyWarnings?: boolean;
  maxWarnings?: number;
}

function inheritOptions(options: RootOptions, source?: RootOptions) {
  if (typeof source?.respectEslintDisableDirectives === "boolean")
    options.respectEslintDisableDirectives = source.respectEslintDisableDirectives;

  if (typeof source?.denyWarnings === "boolean") options.denyWarnings = source.denyWarnings;

  if (typeof source?.maxWarnings === "number") options.maxWarnings = source.maxWarnings;
}

type Specifier = string | { name: string; specifier: string };
type Section = {
  processor?: unknown;
  rules?: Record<string, unknown>;
  options?: RootOptions;
  linterOptions?: { noInlineConfig?: boolean };
  files?: unknown;
  excludeFiles?: unknown;
  basePath?: unknown;
  ignores?: unknown;
  plugins?: Record<string, unknown> | Specifier[];
  jsPlugins?: Specifier[];
  extends?: (string | Section)[];
  overrides?: Section[];
  lint?: Section & RootOptions;
};

export interface Declaration extends Override {
  configFile: string;
  plugins?: string[];
  rules: Record<string, Level>;
}

interface Layer extends ConfigFile {
  owner: string;
}

interface RegistrationSite {
  plugin: Registration;
  name: string;
  configFile: string;
}

interface OtherRegistration {
  owner: string;
  name: string;
  rules: object;
}

// Bun's ESLint flavor can bind one alias to multiple objects but does not
// expose the active object. Keep only IDs also exported by another plugin.
function otherPlugin(value: unknown, site: { owner: string; alias?: string | undefined }) {
  if (
    !value ||
    typeof value !== "object" ||
    !("rules" in value) ||
    !value.rules ||
    typeof value.rules !== "object"
  )
    return;

  const meta = "meta" in value && value.meta;
  const name =
    site.alias ??
    (meta && typeof meta === "object" && "name" in meta && typeof meta.name === "string"
      ? nativeName(meta.name)
      : undefined);

  if (!name) return;

  return { owner: site.owner, name, rules: value.rules };
}

// Importing a helper in a config is not registration. Keep the consumer of
// each extended config, since multiple packages can extend the same base.
export async function collectPlugins({
  configs,
  explicit = [],
  strict,
  format,
}: {
  configs: ConfigFile[];
  strict: boolean;
  explicit: readonly string[] | undefined;
  format: Format | undefined;
}) {
  const entries: RegistrationSite[] = [];
  const other: OtherRegistration[] = [];
  const declarations: Declaration[] = [];
  const flat = new Map<string, Section[]>();
  const configFiles: string[] = [];
  const inline = new Set<string>();
  const seen = new Map<string, RootOptions>();
  const native: RootOptions = {};
  const toml: RootOptions = {};
  const checkChildren =
    !process.versions.bun && configs.filter((file) => file.kind === "eslint").length > 1;
  const traversal: { directory: string; reopened: boolean }[] = [];
  const filters = new Map<string, (file: string) => boolean>();
  const blocked = new Set<string>();
  const allConfigs = configs.map((file) => pathIn(process.cwd(), file.path));
  const requested = new Set(explicit.map((path) => configFor(`${path}/`, allConfigs)));

  function add(value: unknown, site: { owner: string; alias?: string | undefined }) {
    if (!isBretellesPlugin(value)) {
      const registration = process.versions.bun && otherPlugin(value, site);

      if (registration) other.push(registration);

      return;
    }

    entries.push({
      plugin: value,
      name: site.alias ?? nativeName(value.meta.name),
      configFile: site.owner,
    });
  }

  async function load(entry: Specifier, file: Layer) {
    const { specifier, name } =
      typeof entry === "string" ? { specifier: entry, name: undefined } : entry;
    const url = isAbsolute(specifier)
      ? pathToFileURL(specifier).href
      : import.meta.resolve(specifier, pathToFileURL(file.path).href);
    const module = await import(url);
    add(module.default ?? module, { owner: file.owner, alias: name });
  }

  async function section(config: Section, file: Layer): Promise<RootOptions> {
    const { kind, path, owner } = file;
    const options: RootOptions = {};

    for (const base of config.extends ?? []) {
      if (typeof base !== "string") inheritOptions(options, await section(base, file));
      else if (kind === "oxlint")
        inheritOptions(options, await visit({ kind, path: resolve(dirname(path), base), owner }));
    }

    if (kind === "oxlint") inheritOptions(options, config.options);

    const settings = kind === "bun" ? config.lint : config;

    if (settings?.rules) {
      declarations.push({
        configFile: owner,
        ...(kind === "oxlint" &&
          Array.isArray(settings.plugins) && {
            plugins: settings.plugins.filter((name) => typeof name === "string"),
          }),
        ...patterns(settings, false),
        rules: Object.fromEntries(
          Object.entries(settings.rules).map(([id, value]) => [id, level(value)]),
        ),
      });
    }

    if (kind === "bun") {
      inheritOptions(options, config.lint);
      const list = settings?.plugins;

      if (Array.isArray(list))
        for (const item of list) {
          if (typeof item === "string" && bundledPlugin(item, format)) continue;

          await load(item, file);
        }

      return options;
    }

    if (kind === "eslint") {
      if (process.versions.bun) {
        const sections = flat.get(owner) ?? [];
        sections.push(config);
        flat.set(owner, sections);
      }

      for (const [alias, value] of Object.entries(config.plugins ?? {}))
        add(value, { owner, alias });
    } else {
      for (const item of config.jsPlugins ?? []) await load(item, file);
    }

    for (const override of config.overrides ?? []) await section(override, file);

    return options;
  }

  async function visit(file: Layer): Promise<RootOptions> {
    const key = `${file.owner}\0${file.path}`;
    const known = seen.get(key);

    // Two presets can extend the same base. Reapply its settings in order
    // without importing or registering its plugins a second time.
    if (known) return known;

    const options: RootOptions = {};
    seen.set(key, options);
    const config = /\.jsonc?$/.test(file.path)
      ? readJsonConfig(file.path)
      : (await import(pathToFileURL(file.path).href)).default;
    const sections: Section[] = [await config].flat(Infinity);

    if (file.kind === "eslint" && checkChildren)
      filters.set(file.owner, eslintIgnores(file.path, sections));

    // Only native mode can activate a rule inline on an importer outside the selection.
    if (file.kind === "eslint" && !strict) {
      const controls = sections.filter((item) => item?.linterOptions?.noInlineConfig !== undefined);

      if (
        !controls.length ||
        controls.some(
          (item) =>
            !item.linterOptions?.noInlineConfig || item.basePath || item.files || item.ignores,
        )
      )
        inline.add(file.owner);
    }

    for (const item of sections) if (item) inheritOptions(options, await section(item, file));

    return options;
  }

  for (const file of configs) {
    const owner = pathIn(process.cwd(), file.path);
    // ESLint consults the nearest parent config at each directory boundary.
    // Once a child is active, its own ignores replace those of its ancestors.
    const directory = posix.dirname(owner);
    const parent =
      checkChildren && file.kind === "eslint" ? configFor(directory, allConfigs) : undefined;

    if (parent && (blocked.has(parent) || filters.get(parent)?.(file.path))) {
      const reopened = requested.has(owner);
      traversal.push({ directory, reopened });

      if (!reopened) {
        blocked.add(owner);
        continue;
      }
    }

    configFiles.push(owner);
    const options = await visit({ ...file, owner });

    if (file.kind === "bun") inheritOptions(toml, options);
    else if (directory === ".") inheritOptions(native, options);
  }

  // Bun's TOML maxWarnings replaces the Oxlint limit. Either source may
  // independently deny all warnings. Bun omits inherited limits from --print-config.
  const warningLimit =
    native.denyWarnings || toml.denyWarnings ? 0 : (toml.maxWarnings ?? native.maxWarnings);

  const clientProcessors: Record<string, ProcessorCandidate[]> = {};

  for (const [owner, sections] of flat)
    clientProcessors[owner] = await bunAstroProcessors(owner, sections);

  return {
    entries,
    other,
    clientProcessors,
    declarations,
    inline,
    configFiles,
    traversal,
    warningLimit,
    respectEslintDisableDirectives: native.respectEslintDisableDirectives ?? true,
  };
}

export function describePlugins({
  entries,
  other,
  clientProcessors,
  declarations,
  inline,
  configFiles,
  traversal,
  warningLimit,
  respectEslintDisableDirectives,
}: Awaited<ReturnType<typeof collectPlugins>>) {
  const guidance: Guidance[] = [];
  const conflicts = new Set<string>();
  const sources: {
    name: string;
    sources: SourceOptions;
    rules: string[];
    imports: string[];
    configFile: string;
  }[] = [];
  const plans: ScopedPlugin["relatedFiles"][] = [];

  for (const { plugin, name, configFile } of entries) {
    const metadata = plugin[pluginMetadata];

    for (const [rule, { guideline }] of Object.entries(plugin.guidelines)) {
      const id = `${name}/${rule}`;
      guidance.push({ name: id, guideline, configFile });

      if (
        other.some(
          (site) =>
            site.name === name &&
            (site.owner === configFile ||
              site.owner === "bunfig.toml" ||
              configFile === "bunfig.toml") &&
            Object.hasOwn(site.rules, rule),
        )
      )
        conflicts.add(id);
    }

    if (!metadata.sources) continue;

    const selected = new Set(
      metadata.indexed.filter((rule) => {
        if (inline.has(configFile) || (configFile === "bunfig.toml" && inline.size)) return true;

        const id = `${name}/${rule}`;

        return declarations.some((section) => {
          if (
            section.configFile !== configFile &&
            configFile !== "bunfig.toml" &&
            section.configFile !== "bunfig.toml"
          )
            return false;

          return Object.hasOwn(section.rules, id) && section.rules[id] !== "disabled";
        });
      }),
    );

    if (selected.size) {
      sources.push({
        name: `${name} (${configFile})`,
        sources: metadata.sources,
        rules: [...selected],
        imports: (metadata.importRules ?? [])
          .filter((rule) => selected.has(rule))
          .map((rule) => `${name}/${rule}`),
        configFile,
      });
      plans.push(metadata.plan(selected));
    }
  }

  return {
    guidance,
    conflicts: [...conflicts],
    sources,
    plans,
    clientProcessors,
    configFiles,
    traversal,
    warningLimit,
    respectEslintDisableDirectives,
    declarations: process.versions.bun ? declarations : [],
  };
}
