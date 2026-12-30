import type { RawCompilerOptions } from "typescript/sync";
import { join } from "node:path";
import { createFileSystemLayer } from "typescript/fs";
import { API, ModuleDetectionKind } from "typescript/sync";

import type { Dependency, ModuleFacts, Source } from "../model/contract.public.ts";
import type { Project } from "./adapter.ts";
import { createExportLookup, createResolver } from "./resolution.ts";
import { readModule, readDependencies } from "./imports.ts";
import { assertValid, compilerSettings } from "./tsconfig.ts";
import { createValueLookup } from "./symbols.ts";
import { componentPaths, componentFacts, type prepareComponents } from "./components.ts";

export function openCompiler(options: ConstructorParameters<typeof API>[0]) {
  // The synchronous TypeScript channel needs Node's native child-process pipe handles.
  if (process.versions.bun) throw new Error("Run readProject with Node.js 26 LTS.");

  return new API(options);
}

interface ReadInput {
  readonly project: Project;
  readonly documents: ReturnType<typeof prepareComponents>;
  readonly api: API;
  readonly tsconfig: string | undefined;
  readonly sources: ReadonlyMap<string, Source>;
  readonly signal: AbortSignal | undefined;
}

/** Group files by owning configuration and join the edges into one project graph. */
export function readModules({ project, api, sources, signal, tsconfig, documents }: ReadInput) {
  const { components, originals, modulePath } = documents;
  const settings = compilerSettings({
    project,
    api,
    signal,
    tsconfig,
    components: [...components.keys()],
  });
  const grouped = new Map<RawCompilerOptions, string[]>();
  const isolated = new Map<RawCompilerOptions, RawCompilerOptions>();
  const modules = new Map<string, ModuleFacts>();
  const additionalImports: Dependency[] = [];

  for (const { file, analyzed, importsOnly, pathOnly } of sources.values()) {
    if ((!analyzed && !importsOnly) || pathOnly) continue;

    const owner = settings(file);
    let config = owner;

    // Implicit scripts would merge their globals with other components and
    // ordinary JS/TS roots. Leave the host's scope rules intact for those roots.
    if (components.has(file) && owner.moduleDetection !== ModuleDetectionKind.Force) {
      config = isolated.get(owner) ?? { ...owner, moduleDetection: ModuleDetectionKind.Force };
      isolated.set(owner, config);
    }

    const group = grouped.get(config) ?? [];
    group.push(file);
    grouped.set(config, group);
  }

  using runtime = project.runtimeManifests.length
    ? api.createSnapshot({ fileSystem: createFileSystemLayer(project.runtimeManifests) })
    : undefined;

  for (const [options, files] of grouped) {
    signal?.throwIfAborted();
    const paths = (file: string) =>
      componentPaths(file, components.get(file)).map((path) => join(project.root, path));
    const roots = files.flatMap(paths);
    using program = api.createProgram(roots, options);
    using resolver = api.createModuleResolver(options);
    using packageResolver = api.createModuleResolver({
      ...options,
      paths: undefined,
      baseUrl: undefined,
      rootDirs: undefined,
      resolvePackageJsonExports: true,
    });

    const checked = files.filter((file) => sources.get(file)?.analyzed).flatMap(paths);

    if (checked.length) assertValid(program.getSyntacticDiagnostics(checked), originals);

    const compiler = {
      api,
      project,
      modulePath,
      formats: documents.formats,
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
      const input = (path: string) => {
        const source = program.getSourceFile(join(project.root, path));

        if (!source) {
          throw new Error(
            `The TypeScript program omitted ${file}. Check extensions and module settings.`,
          );
        }

        const resolve = createResolver(compiler, { file, path });

        return { file, source, checker, valueSymbols, resolve, sources };
      };
      const component = components.get(file);
      const importsOnly = sources.get(file)?.importsOnly;

      if (component) {
        const facts = componentFacts(component, input);

        if (importsOnly) additionalImports.push(...facts.dependencies);
        else modules.set(file, facts);
      } else if (importsOnly) additionalImports.push(...readDependencies(input(file)));
      else modules.set(file, readModule(input(file)));
    }
  }

  return { modules, additionalImports };
}
