import type { Rules } from "./engine/rules/contract.ts";
import type { RuleSet } from "./definitions/rules.public.ts";
import type { RuleContext } from "./definitions/ownership.public.ts";
import {
  handleInvalidPromise,
  isSynchronous,
  parseDefinition,
} from "./engine/config/validation.public.ts";
import { assertRecord, DirectoriesSchema } from "./definitions/contract.ts";

type Options = Pick<
  Rules,
  "maxParameters" | "namedOptions" | "reviewInterface" | "explicitMembers" | "kebabCase" | "noJsx"
>;
const settings = Symbol("source checks");
export interface SourceCheck {
  readonly [settings]: Options;
}
export type Group = RuleSet | SourceCheck;
export interface Preset {
  readonly rules: readonly Group[];
  /** Resolve inventory-dependent groups after the static groups, once per inspection. */
  readonly rulesFor?: (context: RuleContext) => readonly Group[];
  /** Add feature roots to the starter layout. A complete project layout replaces these roots. */
  readonly featuresIn?: string | readonly string[];
  /** Limit even custom entry selectors to named *.public modules. */
  readonly publicEntries?: "public-only";
  /** Reject direct public type renames. */
  readonly publicTypeAliases?: "forbid";
}

export function sourceCheck(options: Options): SourceCheck {
  return Object.freeze({ [settings]: Object.freeze(options) });
}

/** Bundle checks and optional project conventions. Local rules keep diagnostic priority. */
export function definePreset(preset: Preset): Preset {
  assertRecord(preset, "preset");
  if (!Array.isArray(preset.rules)) throw new Error("Provide a preset with a rules array.");
  for (const key of Object.keys(preset)) {
    if (!["rules", "rulesFor", "featuresIn", "publicEntries", "publicTypeAliases"].includes(key))
      throw new Error(`Unknown preset option "${key}".`);
  }
  if ("rulesFor" in preset && !isSynchronous(preset.rulesFor))
    throw new Error("Provide a synchronous rulesFor factory.");
  if ("publicEntries" in preset && preset.publicEntries !== "public-only")
    throw new Error('Use "public-only" for preset publicEntries.');
  if ("publicTypeAliases" in preset && preset.publicTypeAliases !== "forbid")
    throw new Error('Use "forbid" for preset publicTypeAliases.');
  return Object.freeze({
    ...preset,
    ...("featuresIn" in preset && {
      featuresIn: parseDefinition(DirectoriesSchema, preset.featuresIn),
    }),
    rules: Object.freeze([...preset.rules]),
  });
}

function groups(value: readonly Group[]): readonly Group[] {
  if (!Array.isArray(value)) {
    handleInvalidPromise(value);
    throw new Error("Provide an ordered list of rule groups in rules.");
  }
  return value;
}

/** Project rules have priority. Bind each preset in place so ordering is stable across scans. */
export function preparePresets(
  input: readonly Preset[],
  local: readonly Group[] | NonNullable<Preset["rulesFor"]>,
) {
  if (!Array.isArray(input)) throw new Error("Expected an array of presets.");
  const presets = input.map(definePreset);
  if (typeof local === "function" && !isSynchronous(local))
    throw new Error("Provide a synchronous rule factory.");

  const combined =
    typeof local === "function" || presets.some((preset) => preset.rulesFor)
      ? (context: RuleContext) => [
          ...groups(typeof local === "function" ? local(context) : local),
          ...presets.flatMap(({ rules, rulesFor }) =>
            rulesFor ? [...rules, ...groups(rulesFor(context))] : rules,
          ),
        ]
      : [...groups(local), ...presets.flatMap(({ rules }) => rules)];

  return {
    rules: combined,
    featuresIn: presets.flatMap((preset) => preset.featuresIn ?? []),
    publicOnly: presets.some((preset) => preset.publicEntries === "public-only"),
    forbidAliases: presets.some((preset) => preset.publicTypeAliases === "forbid"),
  };
}

export function collect(input: readonly Group[]) {
  const options: Options = {};
  const rules: RuleSet[] = [];
  for (const group of groups(input)) {
    if (!group || typeof group !== "object") throw new Error("Expected a rule group.");
    if (settings in group) {
      for (const key of Object.keys(group[settings])) {
        if (Object.hasOwn(options, key)) throw new Error(`Duplicate source check: ${key}`);
      }
      Object.assign(options, group[settings]);
    } else {
      assertRecord(group, "rule group");
      rules.push(group);
    }
  }
  return { options, rules };
}
