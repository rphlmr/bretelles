import { isRecord } from "./engine/config/validation.public.ts";
import { validateLinters, type Linter } from "./linters.ts";
import { sourceFilters, type SourceOptions } from "./engine/scan.public.ts";
import { formatList, type Format } from "./formats/contract.public.ts";

/** Project settings. Native configuration owns rule activation, overrides and severities. */
export interface ConfigInput {
  /** Additional document formats, shared by strict checks and the project index. */
  readonly formats?: readonly Format[];
  /** Reject inline lint configuration and use the project's path-specific settings. Defaults to true. */
  readonly strict?: boolean;
  /** Optional file discovery and workspace settings for plugins sharing an index. */
  readonly sources?: SourceOptions;
  /** One or more distinct adapters, for example linters: [oxlint(configured)]. */
  readonly linters: readonly [Linter, ...Linter[]];
}

/** Resolved configuration, with the strict default applied. */
export interface Config extends ConfigInput {
  readonly strict: boolean;
  readonly formats: readonly Format[];
  /** Supply as native settings to give direct linter and editor runs the same project selection. */
  readonly settings: {
    readonly bretelles: { readonly formats: readonly Format[]; readonly sources?: SourceOptions };
  };
}

/**
 * Configure how Bretelles launches native linters and applies project guidance.
 * Use the default export of bretelles.config.ts or bretelles.config.mts, or the named bretelles export of oxlint.config.ts or oxlint.config.mts.
 * @example export const bretelles = defineBretelles({ linters: [oxlint(configured)] })
 */
export function defineBretelles<const List extends ConfigInput["linters"]>(
  config: ConfigInput & { readonly linters: List },
): Config & { readonly linters: readonly [...List] };
export function defineBretelles(config: ConfigInput): Config {
  validateConfigKeys(config);
  validateLinters(config.linters);

  if (config.strict !== undefined && typeof config.strict !== "boolean") {
    throw new TypeError("Use a boolean for strict.");
  }

  if (config.sources !== undefined) validateSources(config.sources);

  const project = Object.freeze({
    formats: formatList.parse(config.formats),
    ...(config.sources && { sources: Object.freeze({ ...config.sources }) }),
  });
  const result = {
    strict: config.strict ?? true,
    linters: Object.freeze([...config.linters] as const),
    ...project,
    settings: Object.freeze({ bretelles: project }),
  };
  // Keep the derived host settings out of a spread or a second validation of this config.
  Object.defineProperty(result, "settings", { enumerable: false });

  return Object.freeze(result);
}

function validateConfigKeys(config: unknown) {
  if (!isRecord(config)) throw new TypeError("Export a config with linters.");

  for (const key of Object.keys(config)) {
    if (key === "rules")
      throw new TypeError(
        "Move rules into a native plugin using bretelles/plugin and register it in the linter config.",
      );

    if (key !== "sources" && key !== "linters" && key !== "strict" && key !== "formats")
      throw new TypeError(`Unknown config key "${key}".`);
  }
}

export function validateSources(sources: unknown): asserts sources is SourceOptions {
  if (!isRecord(sources)) throw new TypeError("Expected source options.");

  for (const key of Object.keys(sources)) {
    if (
      ![
        "from",
        "treatRootAsPackage",
        "tsconfig",
        "workspaces",
        "include",
        "exclude",
        "analyze",
        "pathsOnly",
        "importsOnly",
      ].includes(key)
    )
      throw new TypeError(`Unknown source option "${key}".`);
  }

  sourceFilters(sources);
}
