import { buildGraph, type Cycle, type Grouping } from "../engine/graph.public.ts";
import type { GraphInput, Phase } from "../engine/model/contract.public.ts";
import type { ProjectIssue } from "./contract.ts";

/** Project files onto groups before searching for cross-file cycles. */
export interface CycleQuery extends Grouping {
  /** Also find loops that only close through type imports. */
  readonly includeTypes: boolean;
  /** Set only when file-level cycles are already reported by a companion rule. */
  readonly excludeFileCycles?: boolean;
}

/** One concrete cycle or one re-export whose owner cannot be determined. */
export type CycleIssue = ProjectIssue &
  (
    | { readonly kind: "cycle"; readonly cycle: Cycle }
    | { readonly kind: "ambiguous"; readonly via: string; readonly phase: Phase }
  );

function* uncertain(graph: ReturnType<typeof buildGraph>, includeTypes: boolean) {
  for (const at of graph.ambiguous) {
    if (includeTypes || at.phase === "runtime") yield at;
  }
}

/**
 * Potential reporters for a custom cycle rule, including unresolved re-exports.
 * Use the same grouping and type policy as the rule. A native override may turn
 * off the companion file check, so keep witnesses even when it could cover them.
 */
export function* cycleFiles(project: GraphInput, query: CycleQuery | { includeTypes: boolean }) {
  const graph = buildGraph(project, "groupBy" in query ? query : undefined);

  for (const at of uncertain(graph, query.includeTypes)) yield at.file;

  for (const cycle of graph.cycles({ includeTypes: query.includeTypes })) yield cycle.at.file;
}

/**
 * Find cycles between groups, including those with no cycle between individual files.
 * Return the iterator directly from onProject. It includes uncertain re-exports.
 * Use buildGraph for raw edges or custom projections.
 */
export function* findCycles(project: GraphInput, query: CycleQuery): Generator<CycleIssue, void> {
  const { includeTypes, excludeFileCycles, ...grouping } = query;
  const graph = buildGraph(project, grouping);

  for (const at of uncertain(graph, includeTypes)) {
    yield {
      kind: "ambiguous",
      at,
      via: at.via,
      phase: at.phase,
      related: at.relatedFile,
      message: `Cannot resolve forwarded owner dependencies through ${at.via}. Import the required binding explicitly from its owner or a named re-export.`,
    };
  }

  const excluded = excludeFileCycles ? buildGraph(project).cycles({ includeTypes }) : [];

  for (const cycle of graph.cycles({ includeTypes, excludeFileCycles: excluded })) {
    const label =
      cycle.phase === "type" ? "Owner dependency cycle through type imports" : "Owner import cycle";
    const via = cycle.via.length ? ` via ${cycle.via[0]}` : "";
    const [owner, target] = cycle.path;
    yield {
      kind: "cycle",
      at: cycle.at,
      cycle,
      related: cycle.relatedFile,
      message: `${label} ${cycle.path.join(" → ")}. ${owner} imports ${cycle.origin} from ${target}${via}.`,
    };
  }
}
