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
import { oxlintReport } from "../linters/oxlint-report.public.ts";
import { canonical, type AliasIds, type Canonical } from "../linters/oxlint-rules.public.ts";
import { nativeName, type NativeName } from "../linters/plugin-name.public.ts";

type Native = NonNullable<OxlintConfig["rules"]>;
// Oxlint accepts arbitrary plugin names. Strip its string index to keep literal completions.
type Builtin = keyof { [K in keyof Native as string extends K ? never : K]: true };
type Settings = Native & { [K in AliasIds<Builtin>]?: Native[Canonical<K>] };
type Definitions = {
  [K in keyof Settings]: Settings[K] | { rule: NonNullable<Settings[K]>; guideline: string };
};

/** Native settings, inline guidance and plugin warnings selected for review. */
export interface ConfiguredRules<
  R extends object,
  G = Rules<string>,
  ReviewId extends string = string,
> {
  readonly rules: R;
  readonly guidelines: G;
  readonly reviewWarnings: readonly ReviewId[];
}

type Severity = "error" | "warn";
type GuidedPlugin = {
  readonly meta: { readonly name: string };
  readonly rules: Readonly<Record<string, unknown>>;
};
type Registration = GuidedPlugin | { readonly plugin: GuidedPlugin; readonly name: string };
type PluginId<P> = P extends GuidedPlugin
  ? `${NativeName<P["meta"]["name"]>}/${keyof P["rules"] & string}`
  : P extends { name: infer Name extends string; plugin: infer G extends GuidedPlugin }
    ? `${Name}/${keyof G["rules"] & string}`
    : never;
type Literal<N> = string extends N ? never : N;
type Managed<P> = P extends GuidedPlugin
  ? NativeName<Literal<P["meta"]["name"]>>
  : P extends { name: infer Name extends string; plugin: infer G extends GuidedPlugin }
    ? Literal<Name> | NativeName<Literal<G["meta"]["name"]>>
    : never;
type ValidNames<P extends readonly Registration[]> = {
  [I in keyof P]: P[I] extends { name: infer N extends string }
    ? N extends NativeName<N>
      ? unknown
      : never
    : unknown;
};
type Namespace<K> = K extends `@${infer Scope}/${infer Name}/${string}`
  ? `@${Scope}/${Name}`
  : K extends `${infer Name}/${string}`
    ? Name
    : never;
type Invalid<K, P> = K extends `${string}/${string}`
  ? K extends PluginId<P>
    ? never
    : NativeName<Namespace<K>> extends Managed<P>
      ? K
      : never
  : never;

interface Registered<P extends readonly Registration[]> {
  /** Register the same plugins in jsPlugins. Mirror an explicit alias with { plugin, name }. */
  readonly plugins: P & ValidNames<P>;
}

interface Explicit<P extends readonly Registration[]> extends Registered<P> {
  readonly defaultSeverity?: never;
  readonly review?: never;
}

interface PluginDefaults<
  P extends readonly Registration[],
  Level extends Severity,
  Review extends readonly string[],
> extends Registered<P> {
  /** Applied to current and future plugin rules unless a setting is given explicitly. */
  readonly defaultSeverity: Level;
  /** Set these rules to warn and ask Bretelles to review their warnings. */
  readonly review?: Review;
}

const reviewIds = z.array(z.string().trim().min(1));
const guidedPlugin = z.object({
  meta: z.object({ name: z.string().min(1) }),
  rules: z.record(z.string(), z.unknown()),
});
const pluginOptionsSchema = z.strictObject({
  plugins: z.array(
    z.union([
      guidedPlugin,
      z.strictObject({
        plugin: guidedPlugin,
        name: z
          .string()
          .regex(/^(?:@[\w.-]+(?:\/[\w.-]+)?|[\w.-]+)$/)
          .refine((name) => nativeName(name) === name, "Use a short Oxlint alias."),
      }),
    ]),
  ),
  defaultSeverity: z.enum(["error", "warn"]).exactOptional(),
  review: reviewIds.exactOptional(),
});

// A dynamic review selection can change the default severity at runtime. Only
// a tuple with a definite entry is guaranteed to set that specific rule to warn.
type Included<K, Review extends readonly string[]> = number extends Review["length"]
  ? false
  : {
      [I in keyof Review]: [Review[I]] extends [K] ? true : false;
    }[number];
type LevelFor<
  K,
  Review extends readonly string[],
  Level extends Severity,
> = Review extends readonly string[]
  ? K extends Review[number]
    ? true extends Included<K, Review>
      ? "warn"
      : Level | "warn"
    : Level
  : never;
type Split<
  T,
  Id extends string,
  Review extends readonly string[],
  Level extends Severity,
> = ConfiguredRules<
  { [K in keyof T]: T[K] extends { rule: infer R } ? R : T[K] } & {
    [K in Exclude<Id, keyof T>]: LevelFor<K, Review, Level>;
  },
  {
    [K in keyof T as T[K] extends { guideline: string } ? K : never]: { guideline: string };
  },
  Review[number]
>;

function pluginRules(options: unknown) {
  const namespaces = new Set<string>();
  const aliases = new Map<string, Set<string>>();
  const known = new Set<string>();
  const native = new Map<string, unknown>();
  const reviews = new Set<string>();

  function validate(id: string) {
    if (known.has(id)) return;

    const namespace = /^(@[^/]+\/[^/]+|[^/]+)\//.exec(id)?.[1];

    if (!namespace) return;

    const prefix = nativeName(namespace);
    const alternatives = [...(aliases.get(prefix) ?? [])]
      .map((name) => name + id.slice(namespace.length))
      .filter((name) => known.has(name));

    if (alternatives.length)
      throw new TypeError(`Unknown plugin rule "${id}". Use ${alternatives.join(" or ")}.`);

    if (namespaces.has(prefix) || aliases.has(prefix))
      throw new TypeError(`Unknown plugin rule "${id}".`);
  }

  if (options !== undefined) {
    const { plugins, defaultSeverity, review } = pluginOptionsSchema.parse(options);

    if (review && !defaultSeverity)
      throw new TypeError(
        "Use review with defaultSeverity. For explicit settings, use oxlint(configured, { reviewWarnings }).",
      );

    for (const registration of plugins) {
      const plugin = "plugin" in registration ? registration.plugin : registration;
      const defaultName = nativeName(plugin.meta.name);
      const name = "name" in registration ? registration.name : defaultName;

      if (namespaces.has(name)) throw new TypeError(`Duplicate plugin namespace "${name}".`);

      namespaces.add(name);

      for (const prefix of [name, defaultName]) {
        const names = aliases.get(prefix) ?? new Set<string>();
        names.add(name);
        aliases.set(prefix, names);
      }

      for (const rule of Object.keys(plugin.rules)) {
        const id = `${name}/${rule}`;
        known.add(id);

        if (defaultSeverity) native.set(id, defaultSeverity);
      }
    }

    for (const id of review ?? []) {
      validate(id);

      if (!native.has(id)) throw new TypeError(`Unknown plugin rule "${id}" in review.`);

      native.set(id, "warn");
      reviews.add(id);
    }
  }

  return { validate, native, reviews };
}

type Checked<T, P extends readonly Registration[], Review extends string = never> = T &
  Definitions & {
    [K in keyof T]: K extends Invalid<K, NoInfer<P>[number]> | NoInfer<Review> ? never : unknown;
  };

/**
 * Keep each guideline beside its Oxlint setting. Give `configured.rules` to the native
 * config and pass `configured` to oxlint() for typed review IDs. Pass `plugins` to
 * validate their namespaces while enabling only the rules in the input.
 * @example const configured = configureRules({ "max-params": { rule: ["error", { max: 2 }], guideline: "Use named parameters." } })
 * @example const configured = configureRules(recommended, { plugins: [guard] })
 */
export function configureRules<
  const T extends Definitions,
  const P extends readonly Registration[] = [],
>(input: Checked<T, P>, options?: Explicit<P>): Split<T, never, [], never>;
/**
 * Set a default severity for all current and future rules from these plugins.
 * Explicit settings take precedence. Review IDs receive a warning by default.
 * @example configureRules({}, { plugins: [guard], defaultSeverity: "error", review: ["guard/signature"] })
 */
export function configureRules<
  const T extends Definitions,
  const P extends readonly Registration[],
  Level extends Severity,
  const Review extends readonly NoInfer<PluginId<P[number]>>[] = [],
>(
  input: Checked<T, P, Review[number]>,
  options: PluginDefaults<P, Level, Review>,
): Split<T, PluginId<P[number]>, Review, Level>;
export function configureRules(
  input: Definitions,
  options?: unknown,
): ConfiguredRules<Record<string, unknown>> {
  if (!isRecord(input)) throw new TypeError("Pass a map of Oxlint rules.");

  const { validate, native, reviews } = pluginRules(options);
  const guidelines: [string, { guideline: string }][] = [];

  for (const [name, entry] of Object.entries(input)) {
    validate(name);

    if (reviews.has(name))
      throw new TypeError(
        `"${name}" has both a review default and an explicit setting. Use oxlint(configured, { reviewWarnings: ["${name}"] }) to review its warnings.`,
      );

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

  const identities = new Map<string, string>();

  for (const id of native.keys()) {
    const key = canonical(id);
    const previous = identities.get(key);

    if (previous !== undefined)
      throw new TypeError(
        `Duplicate Oxlint settings for "${previous}" and "${id}". Configure this rule once.`,
      );

    identities.set(key, id);
  }

  return {
    rules: Object.fromEntries(native),
    guidelines: Object.fromEntries(guidelines),
    reviewWarnings: [...reviews],
  };
}

type Plugin<C> = C extends { readonly plugins: readonly (infer P)[] } ? P : string;
type Available<K, P> = K extends `${infer Prefix}/${string}` ? (Prefix extends P ? K : never) : K;
type Declared<C> = C extends { readonly rules: infer R } ? Canonical<keyof R> : never;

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

  if (configured) {
    for (const id of [...reviews, ...(parsed.reviewWarnings ?? [])]) {
      if (!Object.hasOwn(input.rules, id))
        throw new TypeError(`Unknown configured rule "${id}" in reviewWarnings.`);
    }
  }

  const warnings = warningPolicy(
    { ...parsed, reviewWarnings: reviews.concat(parsed.reviewWarnings ?? []) },
    ["--deny-warnings"],
  );
  const nested = disableNestedConfig ? ["--disable-nested-config"] : [];
  const print = localCommand({ ...binary, args: ["--print-config", ...nested] });

  return createLinter({
    label,
    files: parsed.files,
    warnings,
    engine: "oxlint",
    inspectTypes: localCommand({ ...binary, args: ["--rules", "--format", "json"] }),
    disableNestedConfig,
    printConfig(context) {
      const command = print(context);
      return context.config
        ? { ...command, args: [...command.args, "--config", context.config] }
        : command;
    },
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
