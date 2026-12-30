import { posix } from "node:path";

export interface SourceGlobs {
  /** Workspace directory globs, overriding pnpm-workspace.yaml and package.json. [] selects no child workspaces. */
  readonly workspaces?: readonly string[];
  /** Also index matching paths without parsing their contents. Works for non-code assets and source examples. */
  readonly pathsOnly?: readonly string[];
  /** Index only the imports of these callers. The native linter still selects its own files. */
  readonly importsOnly?: readonly string[];
  /** Only index paths matching at least one root-relative glob. Omit to include every discovered source. */
  readonly include?: readonly string[];
  /** Remove matches from the index, including import targets. Wins over `include`. For example, `["dist/**", "vendor/**"]`. */
  readonly exclude?: readonly string[];
  /**
   * Restrict analysis while keeping other files as import targets. Prefix exclusions with `!`.
   * Using `["src/**", "!src/*.test.ts"]` still lets rules catch imports from tests.
   * Exclusions always win. With only exclusions, start from all indexed sources.
   */
  readonly analyze?: readonly string[];
}

function patterns(options: SourceGlobs, key: keyof SourceGlobs) {
  const values = options[key];

  if (values === undefined) return [];

  if (!Array.isArray(values) || (!values.length && key !== "exclude" && key !== "workspaces"))
    throw new TypeError(`Use an array of root-relative globs for sources.${key}.`);

  return values.map((value: unknown) => {
    if (typeof value !== "string") throw new TypeError(`Expected a glob in sources.${key}.`);

    const negative = value.startsWith("!");
    const pattern = (negative ? value.slice(1) : value).replace(/^\.\//, "");

    if (
      !pattern.trim() ||
      /^(?:!|\/|[A-Za-z]:)|\\|\0/.test(pattern) ||
      pattern.split("/").includes("..")
    )
      throw new TypeError(`Invalid root-relative glob "${value}" in sources.${key}.`);

    if (negative && key !== "analyze" && key !== "workspaces")
      throw new TypeError(
        `Use sources.exclude for inventory exclusions. Found "${value}" in sources.${key}.`,
      );

    return { pattern, negative };
  });
}

function matches(file: string, globs: readonly { pattern: string }[]) {
  return globs.some(({ pattern }) => posix.matchesGlob(file, pattern));
}

export function sourceGlobs(options: SourceGlobs) {
  patterns(options, "workspaces");
  const only = patterns(options, "pathsOnly");
  const importers = patterns(options, "importsOnly");
  const include = patterns(options, "include");
  const exclude = patterns(options, "exclude");
  const analyze = patterns(options, "analyze");
  const positive = analyze.filter(({ negative }) => !negative);
  const exclusions = analyze.filter(({ negative }) => negative);

  return {
    pathsOnly: (file: string) => matches(file, only),
    importsOnly: (file: string) => matches(file, importers),
    include: (file: string) =>
      (!include.length || matches(file, include)) && !matches(file, exclude),
    analyze: (file: string) =>
      (!positive.length || matches(file, positive)) && !matches(file, exclusions),
  };
}
