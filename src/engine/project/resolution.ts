import type {
  API,
  ModuleResolver,
  Program,
  RawCompilerOptions,
  ResolvedModule,
  Snapshot,
} from "typescript/sync";
import { isBuiltin } from "node:module";
import { dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createFileSystemLayer } from "typescript/fs";
import { ModuleKind } from "typescript/sync";

import type { Phase, Source } from "../model/contract.ts";
import type { ImportRequest, Project, ResolvePhase, Workspace } from "./adapter.ts";
import { isDeclaration, isSource } from "../ownership/contract.ts";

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

interface ResolutionContext {
  readonly options: RawCompilerOptions;
  readonly resolver: ModuleResolver;
  readonly lookupImplementation: ReturnType<typeof createModuleLookup>;
}

interface Compiler extends ResolutionContext {
  readonly api: API;
  readonly runtime: Snapshot | undefined;
  readonly project: Project;
  readonly program: Program;
  readonly signal: AbortSignal | undefined;
  readonly sources: ReadonlyMap<string, Source>;
  readonly node: ResolutionContext;
  readonly packageResolver: ModuleResolver;
  readonly lookupExport: ReturnType<typeof createModuleLookup>;
}

type Condition = ModuleKind.CommonJS | ModuleKind.ESNext;
type Destination = ReturnType<ResolvePhase>;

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

/** Cache each compiler view, importer directory and condition independently for this scan. */
export function createModuleLookup(resolver: ModuleResolver, defaults?: Snapshot) {
  const views = new Map<Snapshot | undefined, Map<string, ResolvedModule | undefined>>();

  return function lookup({ name, directory, condition, snapshot = defaults }: ModuleLookup) {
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

function createSourceLookup({ api, project }: Compiler) {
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
      const path = project.getCanonicalPath(file);

      if (!isDeclaration(path) || path.split("/").includes("node_modules") || removed.has(file)) {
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

function externalDestination(
  compiler: ResolutionContext,
  lookup: ModuleLookup & {
    readonly resolved: ResolvedModule | undefined;
    readonly phase: Phase;
  },
): Destination {
  const { name, resolved, phase } = lookup;
  const base = { resolution: "external", target: null } as const;
  if (isBuiltin(name)) return { ...base, external: { status: "builtin" } };
  if (!resolved) return { ...base, external: { status: "unresolved" } };

  const declaration = isDeclaration(resolved.resolvedFileName);
  const types = declaration && resolved.packageId?.name;
  const evidence = types ? { declarationPackage: types } : {};
  const active =
    phase === "runtime" && declaration ? compiler.lookupImplementation(lookup) : resolved;
  if (!active || (phase === "runtime" && isDeclaration(active.resolvedFileName))) {
    return { ...base, external: { status: "declaration", ...evidence } };
  }
  const id = active.isExternalLibraryImport && active.packageId;
  return {
    ...base,
    external: {
      status: "resolved",
      ...evidence,
      ...(id && id.name && { package: id.name, subpath: id.subModuleName }),
    },
  };
}

function requireDirectory(from: string, anchor: string | null) {
  if (anchor === null) return null;
  try {
    const path = fileURLToPath(new URL(anchor, pathToFileURL(from)));
    return path.endsWith(sep) ? resolve(path) : dirname(path);
  } catch {
    return null;
  }
}

// Keep the source graph unchanged. A data file can resolve through an alias
// or a loader anchored to another directory, independently of its specifier.
function localAsset(path: string) {
  return isAbsolute(path) || path.startsWith("../") || path.split("/").includes("node_modules")
    ? {}
    : { asset: path };
}

/** Resolve local workspaces through their own exports, independently of aliases and installed symlinks. */
export function createResolver(compiler: Compiler, file: string) {
  const { project, sources, program, packageResolver } = compiler;
  const from = join(project.root, file);
  const importerDirectory = dirname(from);
  const workspace = sources.get(file)?.workspace;
  const getImplementation = createSourceLookup(compiler);

  function resolveAsset(name: string, directory: string): Destination | null {
    if (!name.startsWith(".") || !extname(name) || isSource(name)) {
      return null;
    }

    const absolute = resolve(directory, name);
    if (!project.isFile(absolute)) return null;
    return { resolution: "asset", target: null, ...localAsset(project.getCanonicalPath(absolute)) };
  }

  function resolveExport({
    resolver,
    localPackage,
    directory,
    name,
    condition,
    snapshot,
    actual,
  }: {
    resolver: ModuleResolver;
    localPackage: Workspace;
    directory: string;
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
    const target = imported ? project.getCanonicalPath(imported.resolvedFileName) : null;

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
      target === project.getCanonicalPath(declared.resolvedFileName);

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
  function* readSite({ literal, mode, phase, anchor }: ImportRequest) {
    const name = literal.text;
    const context = anchor === undefined ? compiler : compiler.node;
    const { resolver, options } = context;
    const directory =
      anchor === undefined || anchor === "" || isBuiltin(name)
        ? importerDirectory
        : requireDirectory(from, anchor);
    if (directory === null) {
      return () => ({ resolution: "missing", target: null, unknownRequireBase: true }) as const;
    }
    const loader =
      mode === "module" ? undefined : mode === "require" ? ModuleKind.CommonJS : ModuleKind.ESNext;
    const actual =
      loader === undefined
        ? yield* program.getResolvedModuleFromModuleSpecifier.gen(literal, from)
        : (yield* resolver.resolveModuleName.gen(name, directory, loader)).resolvedModule;
    const packageName = name.split("/", name.startsWith("@") ? 2 : 1).join("/");
    const localPackage = project.packages.get(packageName);
    const snapshot =
      phase === "runtime" && (localPackage || name.startsWith("#")) ? compiler.runtime : undefined;
    const needsMode = localPackage || snapshot || actual?.extension.startsWith(".d.");
    const condition =
      loader ??
      (needsMode &&
      (yield* program.getModeForUsageLocation.gen(from, literal)) === ModuleKind.CommonJS
        ? ModuleKind.CommonJS
        : ModuleKind.ESNext);

    return function destination(requested: Phase): Destination {
      const view = requested === "runtime" ? snapshot : undefined;
      if (localPackage) {
        return resolveExport({
          resolver,
          localPackage,
          directory,
          name,
          condition,
          snapshot: view,
          actual,
        });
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

      const external = () =>
        externalDestination(context, {
          resolved,
          name,
          directory,
          condition,
          snapshot: view,
          phase: requested,
        });
      if (target) {
        if (target.split("/").includes("node_modules")) {
          return external();
        }

        if (requested === "runtime" && isDeclaration(target)) {
          return resolveAsset(name, directory) ?? { resolution: "missing", target: null };
        }

        if (!isSource(target)) {
          return { ...external(), ...localAsset(target) };
        }

        return { resolution: "outside", target };
      }

      return (
        resolveAsset(name, directory) ??
        (isLocal(name, options) ? { resolution: "missing", target: null } : external())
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
