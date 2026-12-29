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
type Split<T> = {
  rules: { [K in keyof T]: T[K] extends { rule: infer R } ? R : T[K] };
  guidelines: {
    [K in keyof T as T[K] extends { guideline: string } ? K : never]: { guideline: string };
  };
};

/**
 * Keep each guideline beside its Oxlint setting. Spread `rules` into the native
 * config and pass `guidelines` to oxlint(). Plain Oxlint settings pass through.
 * @example const { rules, guidelines } = defineRules({ "max-params": { rule: ["error", { max: 2 }], guideline: "Use named parameters." } })
 */
export function defineRules<T extends Definitions>(input: T & Definitions): Split<T>;
export function defineRules(input: Definitions) {
  if (!isRecord(input)) throw new TypeError("Pass a map of Oxlint rules.");

  const native: [string, unknown][] = [];
  const guidelines: [string, { guideline: string }][] = [];

  for (const [name, entry] of Object.entries(input)) {
    if (!isRecord(entry)) {
      native.push([name, entry]);
      continue;
    }

    if (
      entry.rule === undefined ||
      typeof entry.guideline !== "string" ||
      !entry.guideline.trim() ||
      Object.keys(entry).some((key) => key !== "rule" && key !== "guideline")
    )
      throw new TypeError(`Provide rule and guideline for "${name}".`);

    native.push([name, entry.rule]);
    guidelines.push([name, { guideline: entry.guideline }]);
  }

  return { rules: Object.fromEntries(native), guidelines: Object.fromEntries(guidelines) };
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

interface Flags extends PluginFlags {
  /** Ignore nested Oxlint configs for both lint and config lookup. Defaults to false. */
  readonly disableNestedConfig?: boolean;
}

const label = "Oxlint";
const binary = { label, package: "oxlint", entry: "bin/oxlint" };

const settings = pluginOptions.extend({
  disableNestedConfig: z.boolean().exactOptional(),
});

/**
 * Run the project's Oxlint configuration. Completion includes installed built-ins. Oxlint resolves category defaults at runtime.
 * @param rules Project guidelines keyed by native rule name. A guideline takes precedence over native advice.
 * @param flags Optional execution flags. Keep activation and thresholds in the native config.
 * @example oxlint({ "no-debugger": { guideline: "Remove the breakpoint." } }, { denyWarnings: true })
 */
export function oxlint<C extends object = object>(
  rules?: Rules<OxlintRuleName<NoInfer<C>>>,
  flags: Flags = {},
): Linter {
  const parsed = settings.parse(flags);
  const { disableNestedConfig } = parsed;
  const warnings = warningPolicy(parsed, ["--deny-warnings"]);
  const nested = disableNestedConfig ? ["--disable-nested-config"] : [];
  const print = localCommand({ ...binary, args: ["--print-config", ...nested] });

  return createLinter({
    label,
    warnings,
    engine: "oxlint",
    disableNestedConfig,
    canonical,
    rules: rules === undefined ? {} : rules,
    unconfirmed: (context) => unconfirmedRules({ ...context, ...print(context), canonical }),
    command: localCommand({
      ...binary,
      args: ["--format", "json", ...warnings.args, ...nested],
    }),
    listFiles: localCommand({ ...binary, args: ["--debug=files", ...nested] }),
    decode: oxlintReport,
  });
}
