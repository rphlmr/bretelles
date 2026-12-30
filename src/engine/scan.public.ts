import * as fileSystem from "node:fs";
import { resolve } from "node:path";
import { formatFor, formatList, type Format } from "../formats/contract.public.ts";
import { ProjectPathSchema } from "../definitions/contract.public.ts";

import { isGitCheckout, listGitFiles } from "../definitions/git.public.ts";
import { sourceGlobs, type SourceGlobs } from "./project/source-globs.public.ts";
import type { ProjectGraph, Source } from "./model/contract.public.ts";
import { contains, parent } from "./ownership/contract.public.ts";
import { createProjectService } from "./project/service.ts";
import { openCompiler, readModules } from "./project/compiler.ts";
import type { ProjectInput } from "./project/adapter.ts";
import { createOverlay } from "./project/overlay.ts";
import { prepareComponents } from "./project/components.ts";

/** Shared file selection for project rules. Each native linter keeps its own configuration. */
export interface SourceOptions extends SourceGlobs {
  /**
   * Defaults to Git inside a checkout and the filesystem elsewhere.
   * `"git"` includes tracked files still on disk and untracked files that Git does not ignore.
   * `"filesystem"` walks directories, skipping dependencies and generated output.
   */
  readonly from?: "filesystem" | "git";
  /**
   * Does the root package.json describe a package? Defaults to true.
   * In a monorepo, set false if the root only runs scripts. Bretelles still analyzes
   * `scripts/check.ts` but gives it `workspace: null` and skips the root package name
   * when resolving workspace imports. Child workspaces keep their own package identity.
   */
  readonly treatRootAsPackage?: boolean;
  /** Use a single root-relative TS config instead of discovering projects and their references. */
  readonly tsconfig?: string;
}

/** One scan of a local project. All paths except `root` are relative to that root. */
export interface ScanOptions extends SourceOptions {
  /** Additional component formats whose scripts and templates participate in the project graph. */
  readonly formats?: readonly Format[];
  /** Directory to scan. Defaults to the current working directory. */
  readonly root?: string;
  /** Complete list of source paths to index in place of discovery via `from`. Globs still apply. */
  readonly files?: readonly string[];
  /** Files or directories to check. Narrows `project.selected` while preserving the full graph. */
  readonly scope?: readonly string[];
  /**
   * Let a native check select existing paths outside the analysis. If no analyzed
   * files or import-only callers match, keep the inventory and skip the compiler.
   */
  readonly allowTargetScope?: boolean;
  /** Abort an in-progress scan. An aborted scan throws before returning a partial project. */
  readonly signal?: AbortSignal;
  /** Temporarily replace source text for an existing file without writing to disk. */
  readonly edits?: Readonly<Record<string, string>>;
}

const { readProject } = createProjectService({ fileSystem });

export function sourceFilters(options: SourceOptions) {
  if (options.tsconfig !== undefined && !ProjectPathSchema.safeParse(options.tsconfig).success)
    throw new TypeError("Use a literal project-relative config path for sources.tsconfig.");

  if (options.from !== undefined && options.from !== "filesystem" && options.from !== "git")
    throw new TypeError('Choose "git" or "filesystem" for sources.from.');

  if (options.treatRootAsPackage !== undefined && typeof options.treatRootAsPackage !== "boolean")
    throw new TypeError("Use a boolean for sources.treatRootAsPackage.");

  return sourceGlobs(options);
}

interface Snapshot extends ProjectGraph {
  readonly selectedConsumers: ReadonlySet<string>;
}

export function scan(options: ScanOptions): Snapshot {
  options.signal?.throwIfAborted();
  const root = resolve(options.root ?? ".");
  const filters = sourceFilters(options);
  const formats = formatList.parse(options.formats);
  const treatRootAsPackage = options.treatRootAsPackage ?? true;
  const files =
    options.files ??
    (options.from === "git" || (options.from === undefined && isGitCheckout(root))
      ? listGitFiles({
          root,
          formats,
          ...(options.pathsOnly && { pathsOnly: options.pathsOnly }),
          ...(options.importsOnly && { importsOnly: options.importsOnly }),
        })
      : undefined);
  const input: ProjectInput = {
    root,
    ...(files && { files }),
    ...(options.scope && { scope: options.scope }),
    ...(options.signal && { signal: options.signal }),
    treatRootAsPackage,
    ...(options.workspaces && { workspaces: options.workspaces }),
    include: filters.include,
    pathsOnly: (file) => filters.pathsOnly(file) || !!formatFor(file, formats),
    importsOnly: filters.importsOnly,
  };
  const project = readProject(input);
  const sources = new Map<string, Source>();
  const selected = new Set<string>();
  const selectedConsumers = new Set<string>();

  for (const file of project.files) {
    let dir = parent(file);

    while (dir && !project.workspaces.has(dir)) dir = parent(dir);

    const workspace = dir || (treatRootAsPackage ? "" : null);
    const included = filters.analyze(file);
    const pathOnly = filters.pathsOnly(file);
    const importsOnly = included && !pathOnly && filters.importsOnly(file);
    const analyzed = included && !importsOnly;
    sources.set(file, {
      file,
      workspace,
      analyzed,
      ...(pathOnly && { pathOnly: true }),
      ...(importsOnly && { importsOnly: true }),
    });

    if (project.scope.length && !project.scope.some((prefix) => contains(prefix, file))) continue;

    if (analyzed) selected.add(file);

    if (importsOnly) selectedConsumers.add(file);
  }

  const targetsAllowed = options.allowTargetScope && project.scope.length > 0;
  const candidates = [...selected, ...selectedConsumers];

  for (const scope of project.scope) {
    // A native linter also owns files outside the optional plugin index.
    if (targetsAllowed && fileSystem.existsSync(resolve(root, scope))) continue;

    if (!candidates.some((file) => contains(scope, file)))
      throw new Error(`No source files matched "${scope}".`);
  }

  if (!project.scope.length && !selected.size) throw new Error("No source files to analyze.");

  const nativeOnly = targetsAllowed && !selected.size && !selectedConsumers.size;

  if (
    !options.edits &&
    (nativeOnly || ![...sources.values()].some((s) => (s.analyzed || s.importsOnly) && !s.pathOnly))
  ) {
    return {
      root: project.root,
      sources,
      modules: new Map(),
      additionalImports: [],
      selected,
      selectedConsumers,
    };
  }

  const documents = prepareComponents({
    project,
    sources,
    formats,
    edits: options.edits,
    signal: options.signal,
  });
  const { components, virtual } = documents;
  const overlay =
    options.edits || virtual.size
      ? createOverlay({
          root: project.root,
          sources,
          edits: options.edits ?? {},
          virtual,
          components,
        })
      : undefined;

  using api = openCompiler({ cwd: project.root, runExternalCode: false, fs: overlay?.fs });
  const { modules, additionalImports } = readModules({
    project,
    documents,
    api,
    sources,
    tsconfig: options.tsconfig,
    signal: options.signal,
  });
  overlay?.verify();

  return { root: project.root, sources, modules, additionalImports, selected, selectedConsumers };
}
