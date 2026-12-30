import type { GraphInput, Location, Phase } from "./model/contract.public.ts";
import { projectOwners } from "./cycles/forwarding.ts";
import { findCycles, closeLoop } from "./cycles/components.ts";
import type { AmbiguousForward, Arc } from "./cycles/contract.ts";

/** Collapse files into owner groups, such as features. Imports within a group are ignored. */
export type Grouping = {
  /** Return the same non-empty key for all files of a group, or undefined for unowned files. */
  groupBy: (file: string) => string | undefined;
  /** Follow forwarded bindings through unowned modules. Inspect `graph.ambiguous` for uncertain paths. */
  followReexports: boolean;
};

/** One concrete loop through a mutually reachable set of files or groups. */
export type Cycle = {
  /** Import that starts this witness. Use it as the issue's source location. */
  at: Location;
  /** Selected relay or group member when the witness starts outside the requested scope. */
  relatedFile?: string;
  /** A type cycle requires at least one type-only edge to close the loop. */
  phase: Phase;
  /** Ordered witness that returns to its starting point. Use it in the diagnostic message. */
  path: readonly string[];
  /** All members of the cyclic component. Some may be outside the witness path. */
  members: ReadonlySet<string>;
  /** Intermediate re-export files on the first edge, in traversal order. */
  via: readonly string[];
  /** Resolved file supplying the first dependency, after following any re-exports. */
  origin: string;
};

/** Controls which loops are returned by a graph query. */
export interface CycleOptions {
  /** Include components that require a type-only edge to form a cycle. */
  includeTypes: boolean;
  /** File cycles already reported. Omit only identical projected components at the same or a weaker phase. */
  excludeFileCycles?: readonly Cycle[];
}

/** Edges and cycle queries for files or project-defined groups. */
export interface Graph {
  /** Directed imports after grouping and optional re-export traversal. */
  readonly edges: readonly Arc[];
  /** Unresolved re-exports. A selected file on the path can differ from the ambiguous relay. */
  readonly ambiguous: readonly AmbiguousForward[];
  /** One witness per cyclic component that touches the selection. Set includeTypes to catch type-only cycles. */
  cycles(options: CycleOptions): readonly Cycle[];
}

/** Project imports onto files or arbitrary groups without reading the filesystem. */
export function buildGraph(input: GraphInput, grouping?: Grouping): Graph {
  const { selected, modules } = input;
  const sources = new Map(
    [...modules.keys()].map((file) => {
      const owner = grouping ? (grouping.groupBy(file) ?? null) : file;

      if (owner !== null && (typeof owner !== "string" || !owner))
        throw new TypeError("Use a non-empty group name or undefined.");

      return [file, { owner }] as const;
    }),
  );
  const relevant = new Map<string, string>();

  for (const file of selected) {
    const owner = sources.get(file)?.owner;

    if (owner && !relevant.has(owner)) relevant.set(owner, file);
  }

  const { arcs, ambiguous } = projectOwners({
    sources,
    selectedOwners: relevant,
    selected,
    modules,
    grouped: !!grouping,
    followReexports: grouping?.followReexports ?? false,
  });
  function cycles({ includeTypes, excludeFileCycles = [] }: CycleOptions): readonly Cycle[] {
    const edges = includeTypes ? arcs : arcs.filter((arc) => arc.phase === "runtime");
    const covered = excludeFileCycles.map(({ phase, members }) => ({
      phase,
      owners: new Set([...members].flatMap((file) => sources.get(file)?.owner ?? [])),
    }));
    const result: Cycle[] = [];

    for (const loop of findCycles(edges).loops) {
      if (
        covered.some(
          ({ phase, owners }) =>
            (phase === "runtime" || loop.phase === "type") &&
            owners.size === loop.members.size &&
            [...loop.members].every((owner) => owners.has(owner)),
        )
      )
        continue;

      const touchesRelay = (edge: Arc) => edge.via?.some((relay) => selected.has(relay));
      const selectedOwner = [...loop.members].find((group) => relevant.has(group));
      const relatedSource = selectedOwner
        ? relevant.get(selectedOwner)
        : loop.internal.find(touchesRelay)?.via?.find((relay) => selected.has(relay));

      if (!relatedSource) continue;

      // Keep the witness stable across full and focused checks. Changing the
      // reporter could change the rule's native severity or disable it entirely.
      const witness = loop.internal.find((edge) => edge.phase === loop.phase);

      if (!witness) continue;

      const { file, line, column } = witness.dependency;
      const relatedFile = selected.has(file)
        ? undefined
        : (witness.via?.find((relay) => selected.has(relay)) ??
          relevant.get(witness.start) ??
          relatedSource);
      result.push({
        at: { file, line, column },
        ...(relatedFile && { relatedFile }),
        phase: loop.phase,
        path: closeLoop(witness, loop.internal),
        members: loop.members,
        via: witness.via ?? [],
        origin: witness.origin,
      });
    }

    return result;
  }

  return { edges: arcs, ambiguous, cycles };
}
