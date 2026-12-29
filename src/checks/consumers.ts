import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import type { Dependency, DirectExport } from "../engine/model/contract.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { matchesImport } from "../project.ts";
import { withRelatedFiles } from "../plugin/scope.public.ts";
import { onProject } from "../plugin/project.public.ts";
import { incoming } from "./incoming.public.ts";
import { files, fileScope, paths, type Patterns } from "./patterns.ts";

/** Select declarations and the only callers that would make them suspicious. */
export interface ConsumerFilter {
  /** Root-relative globs for modules declaring the exports. */
  readonly from: Patterns;
  /** Require at least one named runtime import from this set and no other known consumer. */
  readonly by: Patterns;
  /** Exclude declarations in public entry points or shared support files. */
  readonly except?: Patterns;
}

/** A named value with concrete imports from one set of callers. */
export interface ExclusiveUse extends DirectExport {
  /** Direct runtime consumers with aliases resolved. A caller in scope comes first when available. */
  readonly consumers: readonly [Dependency, ...Dependency[]];
}

const filter = z.strictObject({ from: paths, by: paths, except: paths.optional() });

function exclusiveUse({
  member,
  edges,
  matches,
  project,
}: {
  project: PluginProject;
  member: string;
  edges: readonly Dependency[];
  matches: (file: string) => boolean;
}) {
  const consumers: Dependency[] = [];

  for (const edge of edges) {
    if (matches(edge.file)) {
      if (matchesImport(edge, { member, phase: "runtime" })) consumers.push(edge);
    } else if (matchesImport(edge, { member, includeOpaque: true })) return;
  }

  const first =
    consumers.find(
      (edge) => project.selected.has(edge.file) || project.selectedConsumers?.has(edge.file),
    ) ?? consumers[0];

  return first && ([first, ...consumers.filter((edge) => edge !== first)] as const);
}

/**
 * Enumerate named runtime exports used only by the chosen callers. Local uses, unknown
 * outside consumers and untouched exports are excluded. External consumers remain unknown.
 * @example findExclusiveConsumers(project, { from: "src/**", by: "tests/**" })
 */
export function* findExclusiveConsumers(
  project: PluginProject,
  options: ConsumerFilter,
): Generator<ExclusiveUse, void> {
  yield* exclusiveConsumers(project, parseDefinition(filter, options));
}

function* exclusiveConsumers(
  project: PluginProject,
  parsed: z.output<typeof filter>,
): Generator<ExclusiveUse, void> {
  const included = fileScope(parsed);
  const matches = files(parsed.by);

  for (const [file, edges] of incoming(project)) {
    if (!included(file, project) || matches(file)) continue;

    const module = project.modules.get(file);

    if (!module) continue;

    if (!module.directExports)
      throw new TypeError("Provide directExports to inspect export consumers.");

    for (const item of module.directExports) {
      if (item.usedLocally) continue;

      const consumers = exclusiveUse({ member: item.name, edges, matches, project });

      if (!consumers) continue;

      const caller = consumers[0].file;

      if (
        project.selected.has(file) ||
        project.selected.has(caller) ||
        project.selectedConsumers?.has(caller)
      )
        yield { ...item, consumers };
    }
  }
}

/**
 * Candidate exports for findExclusiveConsumers. A selected production file does not
 * require visiting its dependencies when the rule only considers test callers.
 */
export function consumerTargets(project: PluginProject, options: ConsumerFilter) {
  return selectedTargets(project, parseDefinition(filter, options));
}

function* selectedTargets(project: PluginProject, parsed: z.output<typeof filter>) {
  const included = fileScope(parsed);
  const matches = files(parsed.by);

  for (const [file, edges] of incoming(project)) {
    if (
      edges.some(
        (edge) =>
          (project.selected.has(edge.file) || project.selectedConsumers?.has(edge.file)) &&
          matches(edge.file),
      ) &&
      included(file, project) &&
      !matches(file)
    )
      yield file;
  }
}

/**
 * Visit named runtime exports used only by the specified callers. Skip local uses,
 * untouched exports and ambiguous outside access. Include callers via sources.importsOnly
 * when they should stay outside the normal checks. External consumers are not knowable.
 * @example exportsUsedOnlyBy({ from: "src/**", by: "tests/**" })
 */
export function exportsUsedOnlyBy(options: ConsumerFilter) {
  const parsed = parseDefinition(filter, options);
  const create = onProject(function* ({ project }) {
    for (const item of exclusiveConsumers(project, parsed)) {
      const callers = new Set(item.consumers.map((edge) => edge.file));
      yield {
        at: item,
        related: item.consumers[0],
        message: `${item.name} is imported only by ${[...callers].join(", ")}.`,
      };
    }
  });

  return withRelatedFiles(create, (project) => selectedTargets(project, parsed));
}
