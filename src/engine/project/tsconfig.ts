import { dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  JsxEmit,
  ModuleKind,
  type API,
  type Diagnostic,
  type RawCompilerOptions,
} from "typescript/sync";
import { isOutsideRoot } from "../ownership/contract.public.ts";
import type { Project } from "./adapter.ts";

export function assertValid(diagnostics: readonly Diagnostic[], source = "TypeScript") {
  if (diagnostics.length) {
    const errors = diagnostics.map((diagnostic) => {
      const line = (diagnostic.startPosition?.line ?? 0) + 1;

      return `${diagnostic.fileName ?? source}:${line} TS${diagnostic.code} ${diagnostic.text}`;
    });

    throw new Error(errors.join("\n"));
  }
}

interface Settings {
  readonly api: API;
  readonly project: Project;
  readonly signal: AbortSignal | undefined;
  readonly tsconfig: string | undefined;
}

interface Owner {
  path: string;
  options: RawCompilerOptions;
}

function comparable({ options, path }: Owner) {
  return { ...options, configFilePath: dirname(path) };
}

// File lists and references come from TypeScript, including inherited paths and exclusions.
// A solution config can own unlisted tooling files while referenced projects own source files.
export function compilerSettings({ api, project, signal, tsconfig }: Settings) {
  const defaults: RawCompilerOptions = {
    module: ModuleKind.NodeNext,
    jsx: JsxEmit.Preserve,
    allowJs: true,
    noEmit: true,
    types: [],
  };
  const cache = new Map<string, { owner: Owner; files: Map<string, ReadonlySet<Owner>> }>();
  const visiting = new Set<string>();

  function read(path: string) {
    signal?.throwIfAborted();
    const previous = cache.get(path);

    if (previous) return previous;

    if (visiting.has(path)) throw new Error(`Circular TypeScript project reference to ${path}.`);

    visiting.add(path);
    const parsed = api.parseConfigFile(path);
    // The scanner supplies root files even when the config includes none.
    assertValid(
      parsed.errors.filter((error) => error.code !== 18003),
      path,
    );
    // TypeScript validates paths and module resolution only at program creation.
    // Check the original options without adding the scanner's extra roots to rootDir.
    using probe = api.createProgram([], parsed.options);
    assertValid(probe.getProgramDiagnostics(), path);
    const owner: Owner = {
      path,
      options: { ...parsed.options, allowJs: true, noEmit: true, types: [] },
    };
    const files = new Map<string, ReadonlySet<Owner>>();

    for (const reference of tsconfig ? [] : (parsed.projectReferences ?? [])) {
      const target = resolve(reference.path);

      if (isOutsideRoot(relative(project.root, target).split(sep).join("/"))) continue;

      const file = project.isFile(target) ? target : join(target, "tsconfig.json");

      if (!project.isFile(file))
        throw new Error(`${path} references a missing TypeScript project: ${target}`);

      const local = project.getCanonicalPath(file);

      if (isOutsideRoot(local)) continue;

      const child = read(join(project.root, local));

      for (const [name, owners] of child.files) {
        const candidates = files.get(name);

        files.set(
          name,
          candidates && candidates !== owners ? new Set([...candidates, ...owners]) : owners,
        );
      }
    }

    // A descendant's membership takes precedence over its parent's broad include.
    if (!tsconfig) {
      const membership = new Set([owner]);

      for (const file of parsed.fileNames) {
        const name = api.getCanonicalFileName(resolve(file));

        if (!files.has(name)) files.set(name, membership);
      }
    }

    const result = { owner, files };
    visiting.delete(path);
    cache.set(path, result);

    return result;
  }

  if (tsconfig) {
    const path = join(project.root, tsconfig);

    if (!project.isFile(path) || isOutsideRoot(project.getCanonicalPath(path)))
      throw new Error(`Expected a tsconfig file in the project: ${tsconfig}`);

    const { owner } = read(path);
    return () => owner.options;
  }

  return (file: string) => {
    const path = project.getConfig(file);

    if (!path) return defaults;

    const { owner, files } = read(path);
    const candidates = files.get(api.getCanonicalFileName(join(project.root, file)));

    if (!candidates) return owner.options;

    if (candidates.size === 1) return candidates.values().next().value?.options ?? owner.options;

    const [first, ...rest] = [...candidates].toSorted((a, b) => a.path.localeCompare(b.path));

    if (!first) return owner.options;

    for (const other of rest) {
      if (!isDeepStrictEqual(comparable(first), comparable(other)))
        throw new Error(
          `Ambiguous TypeScript project for ${file}: ${first.path} and ${other.path}. Narrow include/exclude or set sources.tsconfig.`,
        );
    }

    return first.options;
  };
}
