export {
  definePlugin,
  defineRule,
  defineRules,
  type Plugin,
  type PluginOptions,
} from "./plugin/define.ts";
export { definePreset, type Preset } from "./plugin/preset.ts";
export { onImport, type ImportSite } from "./plugin/imports.ts";
export { onProject } from "./plugin/project.public.ts";
export { importers } from "./plugin/scope.public.ts";
export {
  crossesBoundary,
  resolveImport,
  readModule,
  getExports,
  getReferences,
  type ExportQuery,
  type ImportRequest,
  type ImportPaths,
  type PluginProject,
  type PluginModule,
  type IndexedProject,
  type References,
  type ReferenceTarget,
} from "./plugin/modules.public.ts";
export {
  buildGraph,
  type Graph,
  type Grouping,
  type Cycle,
  type CycleOptions,
} from "./engine/graph.public.ts";
export {
  findReferenceIssues,
  referenceFiles,
  type ReferenceIssue,
  type ReferenceQuery,
} from "./plugin/references.public.ts";
export { findCycles, cycleFiles, type CycleIssue, type CycleQuery } from "./plugin/graph.public.ts";
export {
  sameBinding,
  type GraphInput,
  type Binding,
  type Dependency,
  type ExportedValue,
  type Location,
  type Value,
} from "./engine/model/contract.public.ts";
export type {
  HelperRule,
  NativeContext,
  PluginFile,
  PluginRule,
  RuleFactory,
  RelatedFiles,
  ProjectContext,
  ProjectIssue,
  SyntaxNode,
  Visitors,
} from "./plugin/contract.ts";

export { perProject, getImports, matchesImport, type ImportQuery } from "./project.ts";
export { getConsumers, type ConsumerQuery } from "./checks/incoming.public.ts";
export {
  consumerTargets,
  exportsUsedOnlyBy,
  findExclusiveConsumers,
  type ConsumerFilter,
  type ExclusiveUse,
} from "./checks/consumers.ts";
export { matchesTarget, type ImportTarget, type ModuleTarget } from "./checks/import-targets.ts";
export type { ImportSite as DependencySite } from "./checks/site.public.ts";
export {
  importsFrom,
  noImports,
  noRuntimeImport,
  onlyImportedBy,
  onlyImports,
  importsAcross,
  publicEntries,
  firstMatchingImport,
} from "./plugin/dependencies.ts";
export {
  onFile,
  onEach,
  maxParameters,
  type ParameterLimit,
  type ParameterRules,
  noGlobals,
  noForwarding,
} from "./plugin/local.ts";
export {
  noCallsInCallback,
  noReceiverInCallback,
  type CallbackRestriction,
  type ReceiverRestriction,
} from "./plugin/callbacks.ts";
export { requireCallOrder, type CallOrder } from "./plugin/call-order.ts";
export type {
  Source,
  DirectExport,
  PublicAlias,
  Signature,
  GlobalAccess,
} from "./engine/model/contract.public.ts";
export type { GroupImport } from "./checks/across.public.ts";
export type { PublicEntries } from "./checks/public-entries.public.ts";
export type { GroupBy } from "./checks/groups.ts";
export type { ImportAllowance, ImportRestriction, RuntimeImport } from "./checks/imports.public.ts";
export type { ImportCheck, ImportException } from "./checks/import-check.public.ts";
export type { FileSelector, FileCheck } from "./checks/patterns.ts";
export type { GlobalRestriction } from "./checks/globals.public.ts";
export type { ForwardingRestriction } from "./checks/forwarding.public.ts";
export { noCycles, type CycleCheck } from "./checks/cycles.ts";
export { referencedOnce, type ReferenceOptions } from "./checks/references.ts";
export { requireFiles } from "./checks/files.ts";
export { missingImports } from "./checks/missing.ts";
