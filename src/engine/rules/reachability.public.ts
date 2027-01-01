import type { Dependency, Issue, ProjectGraph } from "../model/contract.ts";
import { matchesTarget, type ReachableImportRule } from "./contract.ts";

function compare(a: string, b: string) {
  return a < b ? -1 : a === b ? 0 : 1;
}

// Two aliases of the same installed entry share one destination. Keep the written
// specifier on the step, including when a package offers several public subpaths.
function destination({ target, specifier, external }: Dependency) {
  if (target) return target;
  if (external?.status === "builtin")
    return specifier.startsWith("node:") ? specifier : `node:${specifier}`;
  if (!external?.package) return specifier;
  return external.subpath ? `${external.package}/${external.subpath}` : external.package;
}

// Break equal-length ties without depending on directory enumeration, import order or locale.
function compareImports(a: Dependency, b: Dependency) {
  return (
    compare(destination(a), destination(b)) ||
    a.line - b.line ||
    a.column - b.column ||
    compare(a.phase, b.phase) ||
    compare(a.specifier, b.specifier)
  );
}

type PathIssue = Extract<Issue, { code: "restricted_path" }>;

interface Visit {
  readonly edge: Dependency | null;
  readonly inScope: boolean;
}

function witness({
  rule,
  previous,
  last,
}: {
  rule: ReachableImportRule;
  previous: ReadonlyMap<string, Visit>;
  last: Dependency;
}): PathIssue {
  const edges = [last];
  let first = last;
  let parent = previous.get(first.file)?.edge;
  while (parent) {
    edges.push(parent);
    first = parent;
    parent = previous.get(first.file)?.edge;
  }

  edges.reverse();
  const target = destination(last);
  return {
    code: "restricted_path",
    ruleId: rule.ruleId,
    file: first.file,
    line: first.line,
    column: first.column,
    target,
    traversal: rule.traversal,
    message: rule.message,
    route: [...edges.map((edge) => edge.file), target],
    steps: edges.map(({ line, column, specifier, phase, resolution, external }) => ({
      line,
      column,
      specifier,
      phase,
      resolution,
      ...(external && { external }),
    })),
  };
}

/** A terminal selector sees the actual importing module, independently of the chosen origin. */
function terminalMatcher(graph: ProjectGraph, rule: ReachableImportRule) {
  const decisions = new Map<Dependency, boolean>();
  return function matches(dependency: Dependency) {
    let value = decisions.get(dependency);
    if (value === undefined) {
      const from = graph.sources.get(dependency.file);
      if (!from) throw new Error(`Missing source for ${dependency.file}.`);
      const to = dependency.target ? (graph.sources.get(dependency.target) ?? null) : null;
      value = matchesTarget(rule.target, Object.freeze({ from, to, dependency }));
      decisions.set(dependency, value);
    }
    return value;
  };
}

/** Scope controls emission only. It never prunes the walk or changes the canonical path. */
export function* checkReachableImports(graph: ProjectGraph, rules: readonly ReachableImportRule[]) {
  const ordered = new Map<string, readonly Dependency[]>();
  function outgoing(file: string) {
    let edges = ordered.get(file);
    if (!edges) {
      const imports = graph.modules.get(file)?.dependencies ?? [];
      edges = imports.length > 1 ? imports.toSorted(compareImports) : imports;
      ordered.set(file, edges);
    }
    return edges;
  }

  for (const rule of rules) {
    const matches = terminalMatcher(graph, rule);
    for (const source of graph.sources.values()) {
      if (source.role === "test" || !rule.from(source)) continue;

      // Map insertion order is a FIFO. One predecessor per module keeps long chains linear.
      const previous = new Map<string, Visit>([
        [source.file, { edge: null, inScope: graph.selected.has(source.file) }],
      ]);
      const reported = new Set<string>();
      for (const [file, visit] of previous) {
        for (const edge of outgoing(file)) {
          if (rule.traversal === "runtime" && edge.phase === "type") continue;
          if (
            edge.resolution !== "external" &&
            edge.resolution !== "source" &&
            edge.resolution !== "package_export"
          )
            continue;

          // Propagate scope once so filtered reports never reconstruct hidden paths.
          const inScope =
            visit.inScope || (edge.target !== null && graph.selected.has(edge.target));
          // Another edge to a visited target may have a different terminal exception.
          if (matches(edge)) {
            const key = edge.target ? `file:${edge.target}` : `external:${destination(edge)}`;
            if (!reported.has(key)) {
              reported.add(key);
              if (inScope) yield witness({ rule, previous, last: edge });
            }
          }
          if (edge.target && graph.modules.has(edge.target) && !previous.has(edge.target)) {
            previous.set(edge.target, { edge, inScope });
          }
        }
      }
    }
  }
}
