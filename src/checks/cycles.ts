import { buildGraph } from "../engine/graph.public.ts";
import { hasInventory, type PluginProject } from "../plugin/modules.public.ts";
import { cycleFiles, findCycles } from "../plugin/graph.public.ts";
import { groups, type GroupBy } from "./groups.ts";
import { isRecord } from "../engine/config/validation.public.ts";
import { withRelatedFiles } from "../plugin/scope.public.ts";
import { onProject } from "../plugin/project.public.ts";

/** Each file is a node by default. Choose a folder pattern or a function for cross-group checks. */
export interface CycleCheck {
  /** Include cycles that require type imports. */
  readonly includeTypes: boolean;
  /** Root-relative folder globs, or the project function that gives a file its owner. */
  readonly groupBy?: GroupBy;
  /** Follow named re-exports through ungrouped files. Ambiguous forwards are reported. */
  readonly followReexports?: boolean;
  /** Exclude cycles already covered by a file-level rule. */
  readonly excludeFileCycles?: boolean;
}

/**
 * Check file or folder dependencies. Folder cycles can exist even when no file imports itself indirectly.
 * @example noCycles({groupBy: "src/features/*", includeTypes:true})
 */
export function noCycles(options: CycleCheck) {
  if (!isRecord(options) || typeof options.includeTypes !== "boolean")
    throw new TypeError("Specify includeTypes for noCycles.");

  const { groupBy, includeTypes, followReexports = false, excludeFileCycles } = options;

  for (const key of Object.keys(options))
    if (!["includeTypes", "groupBy", "followReexports", "excludeFileCycles"].includes(key))
      throw new TypeError(`Unknown cycle option "${key}".`);

  const owners = groupBy === undefined ? undefined : groups(groupBy);

  if (
    typeof followReexports !== "boolean" ||
    (excludeFileCycles !== undefined && typeof excludeFileCycles !== "boolean")
  )
    throw new TypeError("Invalid group options for noCycles.");

  if (!owners && (followReexports || excludeFileCycles))
    throw new TypeError("Specify a groupBy before using group options.");

  function grouping(project: PluginProject) {
    if (!owners) return;

    hasInventory(project);

    return { groupBy: owners(project), followReexports, includeTypes };
  }

  const create = onProject(function* ({ project }) {
    const query = grouping(project);

    if (!query) {
      for (const cycle of buildGraph(project).cycles({ includeTypes })) {
        const label =
          cycle.phase === "type" ? "Dependency cycle through type imports" : "Import cycle";
        yield {
          at: cycle.at,
          related: cycle.relatedFile,
          message: `${label} involving ${[...cycle.members].join(", ")}. ${cycle.path.join(" → ")}.`,
        };
      }

      return;
    }

    yield* findCycles(project, {
      ...query,
      excludeFileCycles: excludeFileCycles ?? false,
    });
  });

  return withRelatedFiles(create, (project) => {
    try {
      return [...cycleFiles(project, grouping(project) ?? { includeTypes })];
    } catch {
      // Only an enabled native rule should fail the check for an invalid groupBy.
      return undefined;
    }
  });
}
