import type { RawCompilerOptions } from "typescript/sync";
import { join } from "node:path";
import { createFileSystemLayer } from "typescript/fs";
import { API } from "typescript/sync";

import type { Dependency, ModuleFacts, Source } from "../model/contract.public.ts";
import type { Project } from "./adapter.ts";
import { createExportLookup, createResolver } from "./resolution.ts";
import { readModule, readDependencies } from "./imports.ts";
import { assertValid, compilerSettings } from "./tsconfig.ts";
import { createValueLookup } from "./symbols.ts";

export function openCompiler(options: ConstructorParameters<typeof API>[0]) {
  // The synchronous TypeScript channel needs Node's native child-process pipe handles.
  if (process.versions.bun) throw new Error("Run readProject with Node.js 26 LTS.");

  return new API(options);
}

interface ReadInput {
  readonly project: Project;
  readonly api: API;
  readonly tsconfig: string | undefined;
  readonly sources: ReadonlyMap<string, Source>;
  readonly signal: AbortSignal | undefined;
}

/** Run one program per owning configuration and join the edges into one project graph. */
export function readModules({ project, api, sources, signal, tsconfig }: ReadInput) {
  const settings = compilerSettings({ project, api, signal, tsconfig });
  const grouped = new Map<RawCompilerOptions, string[]>();
  const modules = new Map<string, ModuleFacts>();
  const additionalImports: Dependency[] = [];

  for (const { file, analyzed, importsOnly, pathOnly } of sources.values()) {
    if ((!analyzed && !importsOnly) || pathOnly) continue;

    const config = settings(file);
    const group = grouped.get(config) ?? [];
    group.push(file);
    grouped.set(config, group);
  }

  using runtime = project.runtimeManifests.length
    ? api.createSnapshot({ fileSystem: createFileSystemLayer(project.runtimeManifests) })
    : undefined;

  for (const [options, files] of grouped) {
    signal?.throwIfAborted();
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
    const valueSymbols = createValueLookup(api, checker);

    for (const file of files) {
      signal?.throwIfAborted();
      const source = program.getSourceFile(join(project.root, file));

      if (!source) {
        throw new Error(
          `The TypeScript program omitted ${file}. Check extensions and module settings.`,
        );
      }

      const resolve = createResolver(compiler, file);
      const input = { file, source, checker, valueSymbols, resolve, sources };

      if (sources.get(file)?.importsOnly) additionalImports.push(...readDependencies(input));
      else modules.set(file, readModule(input));
    }
  }

  return { modules, additionalImports };
}
