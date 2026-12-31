import {
  defineProject as compile,
  type ProjectDefinition,
  type RuleContext,
} from "./definitions/project.public.ts";
import { definePreset, type Group, type Preset } from "./plugins.ts";
import { assertRecord } from "./definitions/contract.ts";
import { isSynchronous, handleInvalidPromise } from "./engine/config/validation.public.ts";

export { definePreset, type Preset, type Group };
export {
  defineRules,
  restrictImports,
  type RuleSet,
  type Rule,
} from "./definitions/rules.public.ts";
export * from "./definitions/selectors.public.ts";
export { defineWiring } from "./definitions/wiring.public.ts";
export { listGitFiles, gitSources } from "./definitions/git.public.ts";
export { defineOwnership, markedOwners } from "./definitions/ownership.public.ts";
export { defineMessages, createMessageFormatter } from "./definitions/messages.public.ts";
export {
  type Project,
  type RuleContext,
  inspectArchitecture,
  discoverProject,
} from "./definitions/project.public.ts";
export type {
  Source,
  ImportContext,
  Issue,
  Report,
  Dependency,
  Review,
} from "./engine/model/contract.ts";

type Policy<T> = T extends unknown ? Omit<T, "rules" | "coding"> : never;
export type Configuration = Policy<ProjectDefinition> & {
  readonly presets?: readonly Preset[];
  readonly rules?: readonly Group[] | ((context: RuleContext) => readonly Group[]);
};

export function defineProject(configuration: Configuration) {
  assertRecord(configuration, "configuration");
  if ("coding" in configuration) throw new Error("Use source checks in rules instead of coding.");
  const { presets = [], rules = [], ...project } = configuration;
  if (!Array.isArray(presets)) throw new Error("Expected an array of presets.");
  const shared = presets.flatMap((preset: Preset) => definePreset(preset).rules);
  if (typeof rules === "function" && !isSynchronous(rules))
    throw new Error("Provide a synchronous rule factory.");
  function withPresets(local: readonly Group[]) {
    if (!Array.isArray(local)) {
      handleInvalidPromise(local);
      throw new Error("Provide an array of rule groups.");
    }
    return [...local, ...shared];
  }
  const groups =
    typeof rules === "function"
      ? (context: RuleContext) => withPresets(rules(context))
      : withPresets(rules);
  return compile({ ...project, coding: { noLintDisable: true }, rules: groups });
}
export { readImportSpecifiers } from "./engine/project/specifiers.public.ts";
