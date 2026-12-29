import type { Diagnostic, RawCompilerOptions } from "typescript/sync";
import { join } from "node:path";
import { createFileSystemLayer } from "typescript/fs";
import { API, JsxEmit, ModuleKind } from "typescript/sync";

import type { Dependency, ModuleFacts, Source } from "../model/contract.public.ts";
import type { Project } from "./adapter.ts";
import { createExportLookup, createResolver } from "./resolution.ts";
import { readModule, readDependencies } from "./imports.ts";

export function openCompiler(options: ConstructorParameters<typeof API>[0]) {
  // The synchronous TypeScript channel needs Node's native child-process pipe handles.
  if (process.versions.bun) throw new Error("Run readProject with Node.js 24.24+.");

  return new API(options);
}

export function assertValid(diagnostics: readonly Diagnostic[]) {
  if (diagnostics.length) {
    const errors = diagnostics.map((diagnostic) => {
      const line = (diagnostic.startPosition?.line ?? 0) + 1;

      return `${diagnostic.fileName ?? "TypeScript"}:${line} TS${diagnostic.code} ${diagnostic.text}`;
    });

    throw new Error(errors.join("\n"));
  }
}

function readOptions(api: API, config: string | null): RawCompilerOptions {
  const parsed = config ? api.parseConfigFile(config) : null;

  if (parsed) {
    // The scanner supplies root files even when the config includes none.
    assertValid(parsed.errors.filter((error) => error.code !== 18003));
  }

  return {
    ...(parsed?.options ?? { module: ModuleKind.NodeNext, jsx: JsxEmit.Preserve }),
    allowJs: true,
    noEmit: true,
    types: [],
  };
}

interface ReadInput {
  readonly project: Project;
  readonly api: API;
  readonly sources: ReadonlyMap<string, Source>;
  readonly signal: AbortSignal | undefined;
}

/** Use the nearest tsconfig for each importer, then join all edges into one project graph. */
export function readModules({ project, api, sources, signal }: ReadInput) {
  const grouped = new Map<string | null, string[]>();
  const modules = new Map<string, ModuleFacts>();
  const additionalImports: Dependency[] = [];

  for (const { file, analyzed, importsOnly, pathOnly } of sources.values()) {
    if ((!analyzed && !importsOnly) || pathOnly) continue;

    const config = project.getConfig(file);
    const group = grouped.get(config) ?? [];
    group.push(file);
    grouped.set(config, group);
  }

  using runtime = project.runtimeManifests.length
    ? api.createSnapshot({ fileSystem: createFileSystemLayer(project.runtimeManifests) })
    : undefined;

  for (const [config, files] of grouped) {
    signal?.throwIfAborted();
    const options = readOptions(api, config);
    const roots = files.map((file) => join(project.root, file));
    using program = api.createProgram(roots, options);
    using resolver = api.createModuleResolver(options);
    using packageResolver = api.createModuleResolver({
      ...options,
      paths: undefined,
      baseUrl: undefined,
      rootDirs: undefined,
      resolvePackageJsonExports: true,
    });

    const checked = files
      .filter((file) => sources.get(file)?.analyzed)
      .map((file) => join(project.root, file));

    if (checked.length) assertValid(program.getSyntacticDiagnostics(checked));

    const compiler = {
      api,
      project,
      program,
      signal,
      sources,
      resolver,
      packageResolver,
      lookupExport: createExportLookup(packageResolver),
      options,
      runtime,
    };
    const checker = program.getProject().checker;

    for (const file of files) {
      signal?.throwIfAborted();
      const source = program.getSourceFile(join(project.root, file));

      if (!source) {
        throw new Error(
          `The TypeScript program omitted ${file}. Check extensions and module settings.`,
        );
      }

      const resolve = createResolver(compiler, file);
      const input = { file, source, checker, resolve };

      if (sources.get(file)?.importsOnly) additionalImports.push(...readDependencies(input));
      else modules.set(file, readModule(input));
    }
  }

  return { modules, additionalImports };
}
