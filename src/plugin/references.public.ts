import type { Binding, Location } from "../engine/model/contract.public.ts";
import type { ProjectIssue } from "./contract.ts";
import {
  getExports,
  getReferences,
  type PluginProject,
  type ReferenceTarget,
} from "./modules.public.ts";

/** Match each direct export of a factory call to references in a collection or fluent chain. */
export interface ReferenceQuery {
  /** Root-relative glob selecting declarations. */
  readonly from: string;
  /** Resolved identity of the factory, independent of local aliases. */
  readonly createdBy: Binding;
  /** Exported array, object of arrays, or a method on a named fluent chain. */
  readonly in: ReferenceTarget;
  /** Number of references this project expects for each matching export. */
  readonly count: number;
}

/** An unreadable collection or the locations of an export whose count differs. */
export type ReferenceIssue = ProjectIssue &
  (
    | { readonly kind: "unverifiable" }
    | { readonly kind: "count"; readonly entry: Binding; readonly references: readonly Location[] }
  );

function collection(project: PluginProject, { from, createdBy, in: target }: ReferenceQuery) {
  const relatedFile = [target.file, createdBy.file].find((file) => project.selected.has(file));
  const expected = getExports(project, { from, initializedBy: createdBy }).filter(
    ({ file }) => relatedFile || project.selected.has(file),
  );
  const first = expected[0];

  if (!first) return;

  const result = getReferences(project, target);

  if ("error" in result) {
    const at =
      result.error ??
      (project.files.has(target.file) ? { file: target.file, line: 1, column: 1 } : first);
    return { kind: "unverifiable" as const, at, related: relatedFile ?? first };
  }

  return { kind: "resolved" as const, expected, relatedFile, result };
}

/**
 * Possible reporters for findReferenceIssues, including producers the registry
 * forgot to import. Leave a missing factory for the enabled native rule to validate.
 */
export function referenceFiles(project: PluginProject, query: ReferenceQuery) {
  const { createdBy, in: target, count } = query;

  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !project.modules.get(createdBy.file)?.declarations.has(createdBy.name)
  )
    return;

  const data = collection(project, query);

  if (!data) return [];

  if (data.kind === "unverifiable") return [data.at.file];

  // Extra references are always reported on the collection. Only a shortfall
  // can be reported at the producer, including one the registry never imports.
  const reporters = new Set([target.file]);

  for (const entry of data.expected) {
    if (data.result.get(entry).length < count) reporters.add(entry.file);
  }

  return reporters;
}

/**
 * Check both ends of a project-defined reference relationship in one pass over the target.
 * Selecting the factory or collection checks every producer. Selecting a producer checks
 * only its exports. An opaque collection yields one issue, never a set of guessed counts.
 * Return the iterator directly from onProject or customize individual messages with map.
 */
export function* findReferenceIssues(
  project: PluginProject,
  query: ReferenceQuery,
): Generator<ReferenceIssue, void> {
  const { in: target, count } = query;

  if (!Number.isSafeInteger(count) || count < 0)
    throw new TypeError("Expected a non-negative reference count.");

  const data = collection(project, query);

  if (!data) return;

  const label = target.method ? `${target.name}.${target.method}` : target.name;

  if (data.kind === "unverifiable") {
    yield {
      ...data,
      message: `Cannot verify ${label} in ${target.file}.`,
    };
    return;
  }

  const { expected, result, relatedFile } = data;

  for (const entry of expected) {
    const references = result.get(entry);

    if (references.length === count) continue;

    yield {
      kind: "count",
      entry,
      references,
      related: relatedFile === target.file ? result.at : (relatedFile ?? entry),
      at: references[count] ?? entry,
      message: `${entry.name} occurs ${references.length} times in ${label}.`,
    };
  }
}
