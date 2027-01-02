import { defineProject as compile, type ProjectDefinition } from "./definitions/project.public.ts";
import { assertRecord } from "./definitions/contract.ts";

export { definePreset, type Preset, type Group } from "./plugins.ts";
export {
  defineRules,
  restrictImports,
  type RuleSet,
  type Rule,
} from "./definitions/rules.public.ts";
export * from "./definitions/selectors.public.ts";
export { defineWiring } from "./definitions/wiring.public.ts";
export { listGitFiles, gitSources } from "./definitions/git.public.ts";
export { inspectWithStringLiterals } from "./definitions/literals.public.ts";
export { indexLayout } from "./definitions/index-layout.public.ts";
export { defineOwnership, markedOwners, type RuleContext } from "./definitions/ownership.public.ts";
export { defineMessages, createMessageFormatter } from "./definitions/messages.public.ts";
export {
  type Project,
  inspectArchitecture,
  discoverProject,
} from "./definitions/project.public.ts";
export type {
  Source,
  ImportContext,
  StringLiteralSite,
  Issue,
  Report,
  Dependency,
  Review,
} from "./engine/model/contract.ts";

type Policy<T> = T extends unknown ? Omit<T, "coding"> : never;
export type Configuration = Policy<ProjectDefinition>;

export function defineProject(configuration: Configuration) {
  assertRecord(configuration, "configuration");
  if ("coding" in configuration) throw new Error("Use source checks in rules instead of coding.");
  return compile({ ...configuration, coding: { noLintDisable: true } });
}
export { readImportSpecifiers } from "./engine/project/specifiers.public.ts";
