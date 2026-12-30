import type {
  API,
  ModuleResolver,
  Program,
  RawCompilerOptions,
  ResolvedModule,
  Snapshot,
} from "typescript/sync";
import { isBuiltin } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { createFileSystemLayer } from "typescript/fs";
import { ModuleKind } from "typescript/sync";

import type { Dependency, Phase, Source } from "../model/contract.public.ts";
import type { ImportRequest, Project, ResolvePhase, Workspace } from "./adapter.ts";
import { isDeclaration, isOutsideRoot, isSource } from "../ownership/contract.public.ts";
import { formatFor, type Format } from "../../formats/contract.public.ts";

function isLocal(specifier: string, options: RawCompilerOptions): boolean {
  if (isBuiltin(specifier)) {
    return false;
  }

  if (/^(?:\.|#|\/|@\/|file:|[a-z]:[\\/])/i.test(specifier)) {
    return true;
  }

  return Object.keys(options.paths ?? {}).some((pattern) => {
    const index = pattern.indexOf("*");

    return index === -1
      ? specifier === pattern
      : specifier.startsWith(pattern.slice(0, index)) &&
          specifier.endsWith(pattern.slice(index + 1));
  });
}

interface Compiler {
  readonly formats: readonly Format[];
  readonly modulePath: (resolved: ResolvedModule) => string | null;
  readonly api: API;
  readonly runtime: Snapshot | undefined;
  readonly project: Project;
  readonly program: Program;
  readonly signal: AbortSignal | undefined;
  readonly options: RawCompilerOptions;
  readonly sources: ReadonlyMap<string, Source>;
  readonly resolver: ModuleResolver;
  readonly packageResolver: ModuleResolver;
  readonly lookupExport: ReturnType<typeof createExportLookup>;
}

type Condition = ModuleKind.CommonJS | ModuleKind.ESNext;
type Destination = Pick<Dependency, "target" | "resolution">;

interface ModuleLookup {
  readonly directory: string;
  readonly name: string;
  readonly condition: Condition;
  readonly snapshot: Snapshot | undefined;
}

interface Lookup extends ModuleLookup {
  readonly resolved: ResolvedModule | undefined;
  readonly resolver: ModuleResolver;
}

/** All importers in one program share a package's self-resolution, never their actual target. */
export function createExportLookup(resolver: ModuleResolver) {
  const views = new Map<Snapshot | undefined, Map<string, ResolvedModule | undefined>>();

  return function lookupExport({ name, directory, condition, snapshot }: ModuleLookup) {
    let cache = views.get(snapshot);

    if (!cache) {
      cache = new Map<string, ResolvedModule | undefined>();
      views.set(snapshot, cache);
    }

    // A missing export is a result too. Re-read it when the next scan creates a new resolver.
    const key = JSON.stringify([directory, name, condition]);

    if (!cache.has(key)) {
      const { resolvedModule } = resolver.resolveModuleName(name, directory, condition, {
        snapshot,
      });
      cache.set(key, resolvedModule);
    }

    return cache.get(key);
  };
}

// A package linked from a sibling checkout loses node_modules in its canonical path.
function isInstalledDependency(path: string, resolved: ResolvedModule | undefined) {
  return (
    path.split("/").includes("node_modules") ||
    (resolved?.isExternalLibraryImport === true && isOutsideRoot(path))
  );
}

function createSourceLookup({ api, project, modulePath }: Compiler) {
  return function getImplementation({
    resolved,
    resolver,
    directory,
    name,
    condition,
    snapshot,
  }: Lookup) {
    const removed = new Set<string>();
    let result = resolved;

    while (result) {
      const file = result.resolvedFileName;
      const path = modulePath(result);

      if (
        !path ||
        !isDeclaration(path) ||
        isInstalledDependency(path, result) ||
        removed.has(file)
      ) {
        return path;
      }

      // A colocated declaration can win over the actual JS file. Keep the same import conditions.
      removed.add(file);
      const manifests = snapshot ? project.runtimeManifests : [];
      using fallback = api.createSnapshot({
        fileSystem: createFileSystemLayer(manifests, { removedPaths: [...removed] }),
      });
      const runtime = resolver.resolveModuleName(name, directory, condition, {
        snapshot: fallback,
      }).resolvedModule;

      if (!runtime) {
        return path;
      }

      result = runtime;
    }

    return null;
  };
}

/** Resolve local workspaces through their own exports, independently of aliases and installed symlinks. */
export function createResolver(compiler: Compiler, { file, path }: { file: string; path: string }) {
  const { project, sources, program, resolver, packageResolver, options } = compiler;
  const from = join(project.root, path);
  const directory = dirname(from);
  const workspace = sources.get(file)?.workspace;
  const getImplementation = createSourceLookup(compiler);

  function resolveAsset(name: string): Destination | null {
    if (!name.startsWith(".") || !extname(name) || isSource(name)) {
      return null;
    }

    const absolute = resolve(directory, name);

    if (!project.isFile(absolute)) return null;

    if (formatFor(name, compiler.formats)) {
      const target = project.getCanonicalPath(absolute);
      return { resolution: sources.has(target) ? "source" : "outside", target };
    }

    return { resolution: "asset", target: null };
  }

  function resolveExport({
    localPackage,
    name,
    condition,
    snapshot,
    actual,
  }: {
    localPackage: Workspace;
    name: string;
    condition: Condition;
    snapshot: Snapshot | undefined;
    actual: ResolvedModule | undefined;
  }): Destination {
    const folder = join(project.root, localPackage.directory);

    // Installed links can retain the original manifest. A local alias must resolve in the runtime view.
    const imported =
      snapshot && actual && !actual.isExternalLibraryImport
        ? resolver.resolveModuleName(name, directory, condition, { snapshot }).resolvedModule
        : actual;
    const target = imported ? compiler.modulePath(imported) : null;

    if (!localPackage.hasExports) {
      return { resolution: "undeclared", target };
    }

    const declared = compiler.lookupExport({
      name,
      directory: folder,
      condition,
      snapshot: undefined,
    });
    const exported = snapshot
      ? compiler.lookupExport({ name, directory: folder, condition, snapshot })
      : declared;

    // A failed self-reference can fall back to an installed link and read its original
    // types condition. Only the workspace's own runtime export can authorize this edge.
    if (snapshot && exported?.isExternalLibraryImport) {
      return { resolution: "undeclared", target };
    }

    const canonical = getImplementation({
      resolved: exported,
      resolver: packageResolver,
      directory: folder,
      name,
      condition,
      snapshot,
    });

    const exposedType =
      declared &&
      target &&
      (imported?.isExternalLibraryImport || isDeclaration(target)) &&
      target === compiler.modulePath(declared);

    if (!canonical || (target && target !== canonical && !exposedType)) {
      return { resolution: "undeclared", target: target ?? canonical };
    }

    const source = sources.get(canonical);

    if (!source || source.workspace !== localPackage.directory) {
      return { resolution: "outside", target: canonical };
    }

    return {
      resolution: source.workspace === workspace ? "source" : "package_export",
      target: canonical,
    };
  }

  // Ask TypeScript about each literal in its own file, including its import or require mode.
  function* readSite({ literal, mode, phase }: ImportRequest) {
    const name = literal.text;
    const actual =
      mode === "module"
        ? yield* program.getResolvedModuleFromModuleSpecifier.gen(literal, from)
        : (yield* resolver.resolveModuleName.gen(
            name,
            directory,
            mode === "require" ? ModuleKind.CommonJS : ModuleKind.ESNext,
          )).resolvedModule;
    const packageName = name.split("/", name.startsWith("@") ? 2 : 1).join("/");
    const localPackage = project.packages.get(packageName);
    const snapshot =
      phase === "runtime" && (localPackage || name.startsWith("#")) ? compiler.runtime : undefined;
    const needsMode = localPackage || snapshot || actual?.extension.startsWith(".d.");
    const condition =
      mode === "require" ||
      (mode === "module" &&
        needsMode &&
        (yield* program.getModeForUsageLocation.gen(from, literal)) === ModuleKind.CommonJS)
        ? ModuleKind.CommonJS
        : ModuleKind.ESNext;

    return function destination(requested: Phase): Destination {
      const view = requested === "runtime" ? snapshot : undefined;

      if (localPackage) {
        return resolveExport({ localPackage, name, condition, snapshot: view, actual });
      }

      const resolved = view
        ? resolver.resolveModuleName(name, directory, condition, { snapshot: view }).resolvedModule
        : actual;
      const target = getImplementation({
        resolved,
        resolver,
        directory,
        name,
        condition,
        snapshot: view,
      });

      if (target && sources.has(target)) {
        return { resolution: "source", target };
      }

      if (target) {
        if (isInstalledDependency(target, resolved)) {
          return { resolution: "external", target: null };
        }

        if (requested === "runtime" && isDeclaration(target)) {
          return resolveAsset(name) ?? { resolution: "missing", target: null };
        }

        if (!isSource(target)) {
          return { resolution: "external", target: null };
        }

        return { resolution: "outside", target };
      }

      return (
        resolveAsset(name) ?? {
          resolution: isLocal(name, options) ? "missing" : "external",
          target: null,
        }
      );
    };
  }

  return function resolveImports(requests: readonly ImportRequest[]) {
    // Bound the variadic call even for generated files with thousands of imports.
    const batchSize = 256;
    const results: ResolvePhase[] = [];

    for (let start = 0; start < requests.length; start += batchSize) {
      compiler.signal?.throwIfAborted();
      const batch = requests.slice(start, start + batchSize);
      results.push(...compiler.api.batch(...batch.map(readSite)));
    }

    return results;
  };
}
