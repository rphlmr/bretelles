import { join, matchesGlob, relative, resolve, sep } from "node:path";
import { isSeq, parseDocument } from "yaml";
import { sourceGlobs } from "./source-globs.public.ts";
import { standaloneConfigs } from "../../definitions/contract.public.ts";

import type { Project, ProjectInput, ProjectServiceDependencies, Workspace } from "./adapter.ts";
import { isOutsideRoot, isSource, parent } from "../ownership/contract.public.ts";
import { ManifestSchema, PatternsSchema } from "./adapter.ts";

const generated = new Set([".cache", "coverage", "dist", "build", "out", ".next"]);

function parseManifest(path: string, text: string) {
  let json: unknown;

  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (cause) {
    throw new Error(`Invalid JSON in ${path}. Check the package manifest.`, { cause });
  }

  const manifest = ManifestSchema.safeParse(json);

  if (!manifest.success) {
    const problem = manifest.error.issues[0];
    const field = problem?.path.join(".") || "package";

    throw new Error(`Invalid ${field} in ${path}. ${problem?.message}`, { cause: manifest.error });
  }

  return manifest.data;
}

/** TypeScript also matches the types condition for a value import. Remove it only in the runtime view. */
function getRuntimeManifest(manifest: ReturnType<typeof parseManifest>) {
  let changed = false;
  const text = JSON.stringify(manifest, (key, value: unknown) => {
    if (key === "types" || key.startsWith("types@") || key === "typings") {
      changed = true;

      return undefined;
    }

    return value;
  });

  return changed ? text : null;
}

function matchesWorkspace(folder: string, patterns: readonly string[]) {
  let matches = false;

  for (const raw of patterns) {
    const pattern = raw.replace(/^!/, "").replace(/^\.\//, "").replace(/\/$/, "");

    if (matchesGlob(folder, pattern)) {
      matches = !raw.startsWith("!");
    }
  }

  return matches;
}

function pnpmWorkspaces(path: string, text: string) {
  try {
    const doc = parseDocument(text);

    if (doc.errors[0]) throw doc.errors[0];

    if (!doc.has("packages")) return;

    const node = doc.get("packages", true);

    if (!isSeq(node)) throw new TypeError("Expected workspace directory globs.");

    const packages = PatternsSchema.parse(node.toJS(doc));
    sourceGlobs({ workspaces: packages });

    return packages;
  } catch (cause) {
    throw new Error(`Invalid ${path} packages. ${String(cause)}`, { cause });
  }
}

function readPackages({
  base,
  files,
  manifests,
  rootManifest,
  treatRootAsPackage,
  readManifest,
  signal,
}: {
  base: string;
  files: ReadonlySet<string>;
  manifests: ReadonlySet<string>;
  rootManifest: ReturnType<typeof parseManifest> | null;
  treatRootAsPackage: boolean;
  readManifest: (path: string) => ReturnType<typeof parseManifest> | null;
  signal: ProjectInput["signal"];
}) {
  const packages = new Map<string, Workspace>();
  const runtimeManifests: [string, string][] = [];
  const directories = new Set(["", ...manifests]);

  // A package can define an import map without being a workspace.
  for (const file of files) {
    for (let folder = parent(file); folder && !directories.has(folder); folder = parent(folder)) {
      directories.add(folder);
    }
  }

  for (const directory of directories) {
    signal?.throwIfAborted();

    const path = join(base, directory, "package.json");
    const manifest = directory ? readManifest(path) : rootManifest;

    if (!manifest) {
      continue;
    }

    const runtime = getRuntimeManifest(manifest);

    if (runtime) {
      runtimeManifests.push([path, runtime]);
    }

    const isPackage = directory ? manifests.has(directory) : treatRootAsPackage;

    if (!manifest.name || !isPackage) {
      continue;
    }

    if (packages.has(manifest.name)) {
      throw new Error(`Duplicate workspace package "${manifest.name}" in ${directory}.`);
    }

    packages.set(manifest.name, { directory, hasExports: manifest.exports != null });
  }

  return { packages, runtimeManifests };
}

/** Keep filesystem access at the project boundary. Each scan owns its caches and cancellation signal. */
export function createProjectService({ fileSystem }: ProjectServiceDependencies) {
  function readManifest(path: string) {
    if (!fileSystem.existsSync(path)) {
      return null;
    }

    return parseManifest(path, fileSystem.readFileSync(path, "utf8"));
  }

  /** Collect sources and workspaces without running project scripts or following directory symlinks. */
  function readProject({
    root,
    files,
    scope = [],
    signal,
    treatRootAsPackage = true,
    workspaces: explicit,
    include,
    pathsOnly,
    importsOnly,
  }: ProjectInput): Project {
    signal?.throwIfAborted();

    const base = fileSystem.realpathSync(root);
    const discovered = new Set<string>();
    const canonicalPaths = new Map<string, string>();
    const manifests = new Set<string>();
    const rootManifest = readManifest(join(base, "package.json"));
    const manifest = rootManifest?.workspaces;
    const yaml = join(base, "pnpm-workspace.yaml");
    const workspaces =
      explicit ??
      (fileSystem.existsSync(yaml)
        ? pnpmWorkspaces(yaml, fileSystem.readFileSync(yaml, "utf8"))
        : undefined);
    // pnpm exclusions win regardless of order. Preserve existing npm pattern ordering.
    const patterns = workspaces
      ? workspaces.toSorted((a, b) => Number(a.startsWith("!")) - Number(b.startsWith("!")))
      : Array.isArray(manifest)
        ? manifest
        : (manifest?.packages ?? []);

    function getLocalPath(file: string) {
      return relative(base, file).split(sep).join("/");
    }

    function normalize(file: string) {
      const path = getLocalPath(resolve(base, file));

      if (isOutsideRoot(path)) {
        throw new Error(`Path "${file}" is outside the project root.`);
      }

      return path;
    }

    function isIgnoredDirectory(folder: string, name: string) {
      if (name === ".git" || name === "node_modules") {
        return true;
      }

      if (!generated.has(name) || (folder && !matchesWorkspace(folder, patterns))) {
        return false;
      }

      const directory = folder ? `${folder}/${name}` : name;

      return (
        !matchesWorkspace(directory, patterns) ||
        !fileSystem.existsSync(join(base, directory, "package.json"))
      );
    }

    function visit(folder: string) {
      signal?.throwIfAborted();

      for (const item of fileSystem.readdirSync(join(base, folder), { withFileTypes: true })) {
        const file = folder ? `${folder}/${item.name}` : item.name;

        if (item.isDirectory() && !isIgnoredDirectory(folder, item.name)) {
          visit(file);
        } else if (item.isFile()) {
          if (item.name === "package.json" && folder && matchesWorkspace(folder, patterns)) {
            manifests.add(folder);
          }

          if (
            !files &&
            (!standaloneConfigs.includes(file) || importsOnly?.(file)) &&
            (isSource(file) || pathsOnly?.(file)) &&
            (!include || include(file))
          ) {
            discovered.add(file);
          }
        }
      }
    }

    if (files) {
      for (const file of files) {
        signal?.throwIfAborted();

        const path = normalize(file);

        if ((!isSource(path) && !pathsOnly?.(path)) || (include && !include(path))) {
          continue;
        }

        const absolute = join(base, path);

        if (normalize(fileSystem.realpathSync(absolute)) !== path) {
          throw new Error(`Use the canonical source path for ${path}.`);
        }

        canonicalPaths.set(absolute, path);
        discovered.add(path);
      }
    }

    if (!files || patterns.length) {
      visit("");
    }

    const { packages, runtimeManifests } = readPackages({
      base,
      files: discovered,
      manifests,
      rootManifest,
      treatRootAsPackage,
      readManifest,
      signal,
    });
    const configs = new Map<string, string | null>();

    function findConfig(folder: string): string | null {
      signal?.throwIfAborted();

      if (!configs.has(folder)) {
        const local = ["tsconfig.json", "jsconfig.json"]
          .map((name) => join(base, folder, name))
          .find(fileSystem.existsSync);
        configs.set(folder, local ?? (folder ? findConfig(parent(folder)) : null));
      }

      return configs.get(folder) ?? null;
    }

    function getCanonicalPath(file: string) {
      signal?.throwIfAborted();
      const cached = canonicalPaths.get(file);

      if (cached !== undefined) {
        return cached;
      }

      const path = getLocalPath(fileSystem.realpathSync(file));
      canonicalPaths.set(file, path);

      return path;
    }

    function isFile(file: string) {
      signal?.throwIfAborted();

      return fileSystem.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
    }

    return {
      root: base,
      files: [...discovered].toSorted(),
      scope: scope.map(normalize),
      packages,
      runtimeManifests,
      workspaces: manifests,
      getConfig: (file) => findConfig(parent(file)),
      getCanonicalPath,
      isFile,
    };
  }

  return { readProject };
}
