import { assertVisitor } from "./engine/config/sync.public.ts";
import { scan, type ScanOptions } from "./engine/scan.public.ts";
import { buildGraph, type Grouping } from "./engine/graph.public.ts";
import type {
  GraphInput,
  Phase,
  Dependency,
  Binding,
  ExportedValue,
  Value,
  ProjectGraph,
  ModuleFacts,
} from "./engine/model/contract.public.ts";
import { sameBinding } from "./engine/model/contract.public.ts";
import { contains } from "./engine/ownership/contract.public.ts";
import type { PluginProject } from "./plugin/modules.public.ts";

/** Optional filters combined with AND. Paths are exact, root-relative source paths. */
export type ImportQuery = {
  /** Only edges originating from this file. */
  from?: string;
  /** Only imports made by files in this directory or its descendants. */
  under?: string;
  /** Resolved destination file, independent of how the import was spelled. */
  target?: string;
  /** Exact module specifier, such as "react-router". Matches named aliases through member. */
  specifier?: string;
  /** Original exported name before local aliasing. Combine with `phase` for mixed imports. */
  member?: string;
  /** Include opaque access, including whole-module import-equals declarations. Defaults to false. */
  includeOpaque?: boolean;
  /** Filter by edge phase, or by the matching selection's phase when `member` is present. */
  phase?: Phase;
};

/** Apply the same query to an individual import or re-export, including mixed type/value statements. */
export function matchesImport(edge: Dependency, query: ImportQuery): boolean {
  if (query.from !== undefined && edge.file !== query.from) return false;

  if (query.under !== undefined && !contains(query.under, edge.file)) return false;

  if (query.target !== undefined && query.target !== edge.target) return false;

  if (query.specifier !== undefined && query.specifier !== edge.specifier) return false;

  // TypeScript import-equals binds the whole module, even with no visible member use.
  if (query.member === undefined || (query.includeOpaque && edge.kind === "import-equals"))
    return query.phase === undefined || query.phase === edge.phase;

  return edge.selections.some(
    (s) =>
      (query.phase === undefined || query.phase === s.phase) &&
      (s.name === query.member || (query.includeOpaque && s.name === null)),
  );
}

/**
 * Find dependency edges without resolving the same specifier twice. Includes external,
 * missing and opaque dependencies. Imports from importsOnly callers stay out of this graph.
 * Filtering by an exact importer visits just its module, even in a full project.
 * @example getImports(project, { from: "src/entry.ts", specifier: "electron" })
 */
export function getImports(
  project: Pick<GraphInput, "modules">,
  query: ImportQuery = {},
): readonly Dependency[] {
  const results: Dependency[] = [];
  const candidates =
    query.from === undefined ? project.modules.values() : [project.modules.get(query.from)];

  for (const module of candidates) {
    if (!module) continue;

    for (const edge of module.dependencies) if (matchesImport(edge, query)) results.push(edge);
  }

  return results;
}

/** A single scan, shared by every rule in this check. All file paths use forward slashes. */
export interface Project extends ProjectGraph {
  /** All analyzed paths. Use `sources` to include files retained only as targets. */
  readonly files: ReadonlySet<string>;
  /** Selected import-only callers, kept separate from the analyzed modules. */
  readonly selectedConsumers: ReadonlySet<string>;
  /** Module facts in `project.selected` order, excluding paths-only files, even across tsconfigs. Iterate directly for rules on comments, signatures or syntax. */
  readonly selectedModules: readonly ModuleFacts[];
  /** Find imports and re-exports across all analyzed files, including callers outside the selection. */
  imports(query?: ImportQuery): readonly Dependency[];
  /** Find exported values. Filter by owner directory or the binding of the factory that initialized them. */
  exports(query?: { under?: string; initializedBy?: Binding }): readonly ExportedValue[];
  /** Read an exported initializer without evaluating application code. Returns undefined for an absent binding. */
  value(binding: Binding): Value | undefined;
  /** True for paths in scope, including importsOnly callers. Pass both endpoints for an import rule. */
  touches(...paths: string[]): boolean;
  /** Build a file graph by default, or group modules into owners to detect cross-feature cycles. */
  graph(grouping?: Grouping): ReturnType<typeof buildGraph>;
}

/**
 * Read one project snapshot without executing its rules, linters or application code.
 * @example readProject({ from: "git", scope: ["src/cart"] })
 */
export function readProject(input: ScanOptions = {}): Project {
  const snapshot = scan(input);
  const files: ReadonlySet<string> = new Set(
    [...snapshot.sources.values()].filter((f) => f.analyzed).map((f) => f.file),
  );
  const modules = [...snapshot.modules.values()];

  function exports(
    query: { under?: string; initializedBy?: Binding } = {},
  ): readonly ExportedValue[] {
    const { under, initializedBy } = query;
    return modules.flatMap((module) =>
      under !== undefined && !contains(under, module.file)
        ? []
        : module.values.filter(
            ({ value }) =>
              !initializedBy || (value.kind === "call" && sameBinding(value.callee, initializedBy)),
          ),
    );
  }

  let fileGraph: ReturnType<typeof buildGraph> | undefined;

  return {
    root: snapshot.root,
    files,
    selected: snapshot.selected,
    selectedConsumers: snapshot.selectedConsumers,
    selectedModules: [...snapshot.selected].flatMap((file) => {
      if (snapshot.sources.get(file)?.pathOnly) return [];

      const module = snapshot.modules.get(file);

      if (!module) throw new Error(`Missing module for selected file "${file}".`);

      return module;
    }),
    sources: snapshot.sources,
    modules: snapshot.modules,
    additionalImports: snapshot.additionalImports,
    imports: (query) => getImports(snapshot, query),
    exports,
    value: ({ file, name }: Binding) =>
      snapshot.modules.get(file)?.values.find((item) => item.name === name)?.value,
    touches: (...paths: string[]) =>
      paths.some((file) => snapshot.selected.has(file) || snapshot.selectedConsumers.has(file)),
    graph: (grouping?: Grouping) =>
      grouping ? buildGraph(snapshot, grouping) : (fileGraph ??= buildGraph(snapshot)),
  };
}

/** Compute a project-specific lookup once for each immutable snapshot. */
export function perProject<T, P extends object = PluginProject>(derive: (project: P) => T) {
  assertVisitor(derive);
  const values = new WeakMap<P, { value: T }>();

  return (project: P): T => {
    let result = values.get(project);

    if (!result) {
      result = { value: derive(project) };
      values.set(project, result);
    }

    return result.value;
  };
}
