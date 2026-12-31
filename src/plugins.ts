import type { Rules } from "./engine/rules/contract.ts";
import type { RuleSet } from "./definitions/rules.public.ts";
import { handleInvalidPromise } from "./engine/config/validation.public.ts";
import { assertRecord } from "./definitions/contract.ts";

type Options = Pick<Rules, "maxParameters" | "reviewInterface" | "explicitMembers" | "kebabCase">;
const settings = Symbol("source checks");
export interface SourceCheck {
  readonly [settings]: Options;
}
export type Group = RuleSet | SourceCheck;
export interface Preset {
  readonly rules: readonly Group[];
}

export function sourceCheck(options: Options): SourceCheck {
  return Object.freeze({ [settings]: Object.freeze(options) });
}

export function definePreset(preset: Preset): Preset {
  assertRecord(preset, "preset");
  if (!Array.isArray(preset.rules) || Object.keys(preset).some((key) => key !== "rules")) {
    throw new Error("Provide a preset with a rules array.");
  }
  return Object.freeze({ rules: Object.freeze([...preset.rules]) });
}

export function collect(groups: readonly Group[]) {
  if (!Array.isArray(groups)) {
    handleInvalidPromise(groups);
    throw new Error("Provide an ordered list of rule groups in rules.");
  }
  const options: Options = {};
  const rules: RuleSet[] = [];
  for (const group of groups as readonly Group[]) {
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
