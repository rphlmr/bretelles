import type { OxlintConfig } from "oxlint";
import * as z from "zod";

import type { Linter } from "../linters.ts";
import { isRecord } from "../engine/config/validation.public.ts";
import {
  createLinter,
  warningPolicy,
  localCommand,
  pluginOptions,
  type PluginFlags,
  type Rules,
} from "../linters/adapter.public.ts";
import { unconfirmedRules, type FlatNames } from "../linters/flat.public.ts";
import { canonical, oxlintReport } from "../linters/oxlint-report.public.ts";

type Native = NonNullable<OxlintConfig["rules"]>;
type Definitions = {
  [K in keyof Native]: Native[K] | { rule: NonNullable<Native[K]>; guideline: string };
};

/** Native settings, inline guidance and plugin warnings selected for review. */
export interface ConfiguredRules<R extends object, G = Rules<string>> {
  readonly rules: R;
  readonly guidelines: G;
  readonly reviewWarnings: readonly string[];
}

type Severity = "error" | "warn";
type GuidedPlugin = { readonly guidelines: Record<string, { guideline: string }> };
type PluginId<P> = P extends GuidedPlugin ? keyof P["guidelines"] & string : never;

interface PluginDefaults<
  P extends readonly GuidedPlugin[],
  Level extends Severity,
  Review extends string,
> {
  /** Enable the plugins' rules under their own namespaces. Register their paths in jsPlugins. */
  readonly plugins: P;
  /** Applied to current and future plugin rules unless a setting is given explicitly. */
  readonly defaultSeverity: Level;
  /** Default these plugin rules to warn and ask Bretelles to review their warnings. */
  readonly review?: readonly Review[];
}

const reviewIds = z.array(z.string().trim().min(1));
const pluginDefaults = z.strictObject({
  plugins: z.array(
    z.object({ guidelines: z.record(z.string(), z.object({ guideline: z.string() })) }),
  ),
  defaultSeverity: z.enum(["error", "warn"]),
  review: reviewIds.default([]),
});

type Split<T, Defaults> = ConfiguredRules<
  { [K in keyof T]: T[K] extends { rule: infer R } ? R : T[K] } & Omit<Defaults, keyof T>,
  {
    [K in keyof T as T[K] extends { guideline: string } ? K : never]: { guideline: string };
  }
>;

/**
 * Keep each guideline beside its Oxlint setting. Give `configured.rules` to the native
 * config and pass `configured` to oxlint() for typed review IDs. Optional plugin defaults
 * enable all rules of the selected plugins. Individual settings take precedence over defaults.
 * @example const configured = configureRules({ "max-params": { rule: ["error", { max: 2 }], guideline: "Use named parameters." } })
 */
export function configureRules<
  T extends Definitions,
  const P extends readonly GuidedPlugin[] = [],
  Level extends Severity = Severity,
  Review extends NoInfer<PluginId<P[number]>> = never,
>(
  input: T & Definitions,
  defaults?: PluginDefaults<P, Level, Review>,
): Split<T, { [K in PluginId<P[number]>]: K extends Review ? "warn" : Level }>;
export function configureRules(
  input: Definitions,
  defaults?: PluginDefaults<readonly GuidedPlugin[], Severity, string>,
): ConfiguredRules<Record<string, unknown>> {
  if (!isRecord(input)) throw new TypeError("Pass a map of Oxlint rules.");

  const native = new Map<string, unknown>();
  const guidelines: [string, { guideline: string }][] = [];
  const reviewWarnings: string[] = [];

  if (defaults !== undefined) {
    const { plugins, defaultSeverity, review } = pluginDefaults.parse(defaults);

    for (const plugin of plugins) {
      for (const id of Object.keys(plugin.guidelines)) {
        if (native.has(id)) throw new TypeError(`Duplicate plugin rule "${id}".`);

        native.set(id, defaultSeverity);
      }
    }

    for (const id of new Set(review)) {
      if (!native.has(id)) throw new TypeError(`Unknown plugin rule "${id}" in review.`);

      native.set(id, "warn");
      reviewWarnings.push(id);
    }
  }

  for (const [name, entry] of Object.entries(input)) {
    if (!isRecord(entry)) {
      native.set(name, entry);
      continue;
    }

    if (
      entry.rule === undefined ||
      typeof entry.guideline !== "string" ||
      !entry.guideline.trim() ||
      Object.keys(entry).some((key) => key !== "rule" && key !== "guideline")
    )
      throw new TypeError(`Provide rule and guideline for "${name}".`);

    native.set(name, entry.rule);
    guidelines.push([name, { guideline: entry.guideline }]);
  }

  return {
    rules: Object.fromEntries(native),
    guidelines: Object.fromEntries(guidelines),
    reviewWarnings,
  };
}

// Oxlint accepts arbitrary plugin names. Strip its string index to keep literal completions.
type Builtin = keyof { [K in keyof Native as string extends K ? never : K]: true };
type Plugin<C> = C extends { readonly plugins: readonly (infer P)[] } ? P : string;
type Available<K, P> = K extends `${infer Prefix}/${string}` ? (Prefix extends P ? K : never) : K;
type Normalize<K> = K extends `eslint/${infer Name}` ? Name : K;
type Declared<C> = C extends { readonly rules: infer R } ? Normalize<keyof R> : never;

/** Include configured plugins and overrides. Only Oxlint knows which categories apply. */
export type OxlintRuleName<C extends object = object> =
  | Exclude<Available<Builtin, Plugin<C>>, Declared<C>>
  | FlatNames<C>;

interface Flags<Name extends string = string> extends PluginFlags<Name> {
  /** Ignore nested Oxlint configs for both lint and config lookup. Defaults to false. */
  readonly disableNestedConfig?: boolean;
}

const label = "Oxlint";
const binary = { label, package: "oxlint", entry: "bin/oxlint" };

const settings = pluginOptions.extend({
  disableNestedConfig: z.boolean().exactOptional(),
});

// A direct guideline map can contain rules named "rules", "guidelines" and "reviewWarnings".
function isConfigured(
  input: Rules<string> | ConfiguredRules<object>,
): input is ConfiguredRules<object> {
  return (
    isRecord(input) &&
    Array.isArray(input.reviewWarnings) &&
    isRecord(input.rules) &&
    isRecord(input.guidelines)
  );
}

/**
 * Run the project's Oxlint configuration. Completion includes installed built-ins. Oxlint resolves category defaults at runtime.
 * @param rules Project guidelines keyed by native rule name. A guideline takes precedence over native advice.
 * @param flags Optional execution flags. Keep activation and thresholds in the native config.
 * @example oxlint({ "no-debugger": { guideline: "Remove the breakpoint." } }, { denyWarnings: true })
 */
export function oxlint<C extends object = object>(
  rules?: Rules<OxlintRuleName<NoInfer<C>>>,
  flags?: Flags,
): Linter;
/**
 * Use the result of configureRules(). All configured IDs are available to reviewWarnings,
 * including plugin rules. Oxlint determines severity after applying per-file overrides.
 * @example oxlint(configured, { reviewWarnings: ["shop/external-signature"] })
 */
export function oxlint<R extends object>(
  configured: ConfiguredRules<R>,
  flags?: Flags<keyof NoInfer<R> & string>,
): Linter;
export function oxlint(
  input: Rules<string> | ConfiguredRules<object> = {},
  flags: Flags = {},
): Linter {
  const configured = isConfigured(input);
  const rules = configured ? input.guidelines : input;
  const parsed = settings.parse(flags);
  const { disableNestedConfig } = parsed;
  const reviews = configured ? reviewIds.parse(input.reviewWarnings) : [];
  const warnings = warningPolicy(
    { ...parsed, reviewWarnings: reviews.concat(parsed.reviewWarnings ?? []) },
    ["--deny-warnings"],
  );
  const nested = disableNestedConfig ? ["--disable-nested-config"] : [];
  const print = localCommand({ ...binary, args: ["--print-config", ...nested] });

  return createLinter({
    label,
    warnings,
    engine: "oxlint",
    disableNestedConfig,
    canonical,
    rules,
    unconfirmed: (context) => unconfirmedRules({ ...context, ...print(context), canonical }),
    command: localCommand({
      ...binary,
      args: ["--format", "json", ...warnings.args, ...nested],
    }),
    listFiles: localCommand({ ...binary, args: ["--debug=files", ...nested] }),
    decode: oxlintReport,
  });
}
