import { localTarget, sameBinding } from "../engine/model/contract.public.ts";
import { posix } from "node:path";
import type {
  Binding,
  Dependency,
  ExportedValue,
  GraphInput,
  Location,
  ModuleFacts,
  Source,
  Value,
} from "../engine/model/contract.public.ts";

/** Minimal module data shared with native plugins. It contains no compiler or executable code. */
export type PluginModule = Pick<
  ModuleFacts,
  "file" | "dependencies" | "forwards" | "declarations" | "values" | "chains"
> &
  Partial<Pick<ModuleFacts, "directExports" | "aliases" | "signatures" | "globals" | "comments">>;

/** Facts for one lint run. A project may supply these from its own parser or an existing snapshot. */
export interface PluginProject extends GraphInput {
  /** Root-relative POSIX paths that participate in the analysis. */
  readonly files: ReadonlySet<string>;
  /** Import, re-export and initialization data keyed by root-relative file. */
  readonly modules: ReadonlyMap<string, PluginModule>;
  /** Workspace and analysis status, including importsOnly and unanalyzed targets. Provided by readProject. */
  readonly sources?: ReadonlyMap<string, Source>;
  /** Imports from files kept out of the production graph, such as tests. */
  readonly additionalImports?: readonly Dependency[];
  /** Selected importsOnly callers. These can be the only files in a focused check. */
  readonly selectedConsumers?: ReadonlySet<string>;
}

/** Data needed to distinguish workspaces, skipped targets and unresolved imports. */
export interface IndexedProject extends PluginProject {
  readonly sources: ReadonlyMap<string, Source>;
}

/** A file and its resolved import target. External or unresolved imports have no target. */
export interface ImportPaths {
  readonly from: string;
  readonly to: string;
}

/**
 * True when both endpoints match distinct groups. Ungrouped files cross no boundary.
 * Groups are root-relative globs. Order overlapping groups from most specific to least specific.
 * @example crossesBoundary({ from, to }, ["app/**", "worker/**"])
 */
export function crossesBoundary({ from, to }: ImportPaths, groups: readonly string[]): boolean {
  const source = groups.findIndex((pattern) => posix.matchesGlob(from, pattern));

  if (source < 0) return false;

  const target = groups.findIndex((pattern) => posix.matchesGlob(to, pattern));

  return target >= 0 && target !== source;
}

/** Look up the already parsed facts for one file. No application module is executed. */
export function readModule(project: PluginProject, file: string): PluginModule | undefined {
  return project.modules.get(file);
}

/** Filter direct variable exports, optionally by source glob or resolved factory binding. */
export interface ExportQuery {
  /** A root-relative file glob. */
  readonly from?: string;
  /** Include only direct calls to this factory, even when imported under an alias. */
  readonly initializedBy?: Binding;
}

/**
 * Get exported initializers without evaluating them. A missing factory is a configuration error.
 * @example getExports(project, { from: "plugins/**", initializedBy: { file: "api.ts", name: "declare" } })
 */
export function getExports(
  project: PluginProject,
  { from, initializedBy }: ExportQuery = {},
): readonly ExportedValue[] {
  if (
    initializedBy &&
    !readModule(project, initializedBy.file)?.declarations.has(initializedBy.name)
  ) {
    throw new TypeError(
      `Cannot find the factory export "${initializedBy.name}" in "${initializedBy.file}". Check the binding and sources.analyze.`,
    );
  }

  const matches: ExportedValue[] = [];

  for (const { file, values } of project.modules.values()) {
    if (!values.length || (from !== undefined && !posix.matchesGlob(file, from))) continue;

    for (const entry of values) {
      if (
        !initializedBy ||
        (entry.value.kind === "call" && sameBinding(entry.value.callee, initializedBy))
      )
        matches.push(entry);
    }
  }

  return matches;
}

/** A collection of exported references or a chain of explicitly named method calls. */
export type ReferenceTarget = Binding & { readonly method?: string };

/** A static lookup, or the exact expression that could not be verified. */
export type References =
  | { readonly at: Location; readonly get: (binding: Binding) => readonly Location[] }
  | { readonly error: Location | undefined };

/**
 * Index an exported array, a record of arrays, or a fluent chain by the referenced export.
 * Aliases preserve identity. Computed and spread entries return an error instead of a partial count.
 * Build once before looping over declarations. Each lookup uses the file and export name.
 */
export function getReferences(project: PluginProject, target: ReferenceTarget): References {
  const module = readModule(project, target.file);
  const index = new Map<string, Map<string, Location[]>>();
  function add(binding: Binding, at: Location) {
    const entries = index.get(binding.file) ?? new Map<string, Location[]>();
    const references = entries.get(binding.name) ?? [];
    references.push(at);
    entries.set(binding.name, references);
    index.set(binding.file, entries);
  }
  const collection = target.method
    ? module?.chains.find((item) => item.name === target.name)
    : module?.values.find((item) => item.name === target.name);

  if (!collection) return { error: undefined };

  if ("calls" in collection) {
    for (const call of collection.calls) {
      if (call.method !== target.method) continue;

      if (!call.argument) return { error: call };

      add(call.argument, call);
    }
  } else {
    const { value } = collection;
    const lists: Iterable<Value> = value.kind === "object" ? value.properties.values() : [value];

    for (const list of lists) {
      if (list.kind !== "array") return { error: list };

      for (const entry of list.items) {
        if (entry.kind !== "reference") return { error: entry };

        add(entry.binding, entry);
      }
    }
  }

  return { at: collection, get: ({ file, name }) => index.get(file)?.get(name) ?? [] };
}

/** A specifier can resolve differently between an import and a require in the same file. */
export interface ImportRequest {
  readonly from: string;
  readonly specifier: string;
  readonly kind?: Dependency["kind"];
  /** Inline type members can resolve separately from values in the same import. */
  readonly phase?: Dependency["phase"];
}

const targets = new WeakMap<PluginModule, Map<string, Dependency[]>>();

/**
 * Look up a canonical local target, including workspace and tsconfig aliases.
 * The file may be private. Check the dependency's resolution for export visibility.
 * Index each module lazily. Include the syntax kind for imports with different resolution modes.
 */
export function resolveImport(
  project: PluginProject,
  { from, specifier, kind, phase }: ImportRequest,
) {
  const module = readModule(project, from);

  if (!module) return;

  let index = targets.get(module);

  if (!index) {
    index = new Map();

    for (const edge of module.dependencies) {
      if (!edge.target) continue;

      const entries = index.get(edge.specifier) ?? [];
      entries.push(edge);
      index.set(edge.specifier, entries);
    }

    targets.set(module, index);
  }

  return (
    index
      .get(specifier)
      ?.find(
        (edge) =>
          (kind === undefined || kind === edge.kind) &&
          (phase === undefined || phase === edge.phase) &&
          localTarget(project, edge) !== undefined,
      )?.target ?? undefined
  );
}

export function hasInventory(project: PluginProject): asserts project is IndexedProject {
  if (!project.sources)
    throw new TypeError("Provide project.sources or use readProject for indexed imports.");
}
