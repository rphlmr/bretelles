import type { Dependency } from "../engine/model/contract.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { getImports, matchesImport, perProject, type ImportQuery } from "../project.ts";

/** All resolved consumers, including importsOnly callers. One reverse index per immutable snapshot. */
export const incoming = perProject((project: PluginProject) => {
  const edges = new Map<string, Dependency[]>();
  function add(edge: Dependency) {
    if (!edge.target || edge.target === edge.file) return;

    if (edge.resolution !== "source" && edge.resolution !== "package_export") return;

    const list = edges.get(edge.target) ?? [];
    list.push(edge);
    edges.set(edge.target, list);
  }

  for (const edge of getImports(project)) add(edge);

  for (const edge of project.additionalImports ?? []) add(edge);

  return edges;
});

/** Direct consumers of a resolved file. Include importsOnly callers unless explicitly excluded. */
export interface ConsumerQuery extends Pick<ImportQuery, "phase" | "member" | "includeOpaque"> {
  /** Root-relative target file, independent of how each caller wrote the import. */
  readonly file: string;
  /** Set to false to limit results to analyzed modules. Defaults to true. */
  readonly includeImportsOnly?: boolean;
}

/**
 * Find direct incoming dependencies, including re-exports and aliases. The entire project
 * is considered, even in a scoped run. Unresolved paths never count as callers.
 * @example getConsumers(project, { file: "lib.ts", member: "read", phase: "runtime" })
 */
export function getConsumers(project: PluginProject, query: ConsumerQuery): readonly Dependency[] {
  const edges = incoming(project).get(query.file) ?? [];

  if (!query.member && !query.phase && query.includeImportsOnly !== false) return edges;

  return edges.filter(
    (edge) =>
      (query.includeImportsOnly !== false || project.files.has(edge.file)) &&
      matchesImport(edge, query),
  );
}
