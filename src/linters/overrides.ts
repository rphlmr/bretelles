import { Minimatch } from "minimatch";

export interface Override {
  files?: string[] | null;
  excludeFiles?: string[] | null;
}

function globs(value: unknown, printed: boolean) {
  if (!Array.isArray(value) || !value.every((pattern) => typeof pattern === "string")) return null;

  // Oxlint has already expanded *.ts to **/*.ts and stripped ./ from ./*.ts
  // in --print-config. Only normalize raw declarations from Bun.
  if (printed) return value;

  return value.map((pattern) =>
    pattern.includes("/") ? pattern.replace(/^\.\//, "") : `**/${pattern}`,
  );
}

export function patterns(
  section: { files?: unknown; excludeFiles?: unknown },
  printed: boolean,
): Override {
  return {
    ...(section.files !== undefined && { files: globs(section.files, printed) }),
    ...(section.excludeFiles !== undefined && {
      excludeFiles: globs(section.excludeFiles, printed),
    }),
  };
}

// Oxlint matches relative paths case-sensitively on every platform, including dotfiles.
function matcher(input: Override["files"]) {
  if (input === undefined) return () => true;

  if (!input) return () => undefined;

  const tests = input.map((pattern) => {
    // Only simple literal lists like *.{js,ts} agree across the native engines.
    // A globstar inside an alternative can match a different number of directories.
    const simple = pattern.replace(/\{[\w.@+-]+(?:,[\w.@+-]+)+\}/g, "");
    const uncertain = /[!()[\]\\|{}]/.test(simple) || /\{[^}]*\.\./.test(pattern);
    // An unsupported pattern under legacy/ still cannot affect src/.
    const prefix = pattern.includes("..") ? undefined : /^(?:[\w.@+-]+\/)+/.exec(pattern)?.[0];

    if (uncertain)
      return (file: string) => (prefix && !file.startsWith(prefix) ? false : undefined);

    const glob = new Minimatch(pattern, {
      platform: "linux",
      dot: true,
      nocase: false,
      nocomment: true,
      nonegate: true,
      noext: true,
      preserveMultipleSlashes: true,
      optimizationLevel: 0,
    });

    // '?' can count bytes or characters, depending on the host.
    if (!pattern.includes("?")) return (file: string) => glob.match(file);

    return (file: string) => {
      if (prefix && !file.startsWith(prefix)) return false;

      return /\P{ASCII}/u.test(file) ? undefined : glob.match(file);
    };
  });

  return (file: string) => {
    let matched: boolean | undefined = false;

    for (const test of tests) {
      const match = test(file);

      if (match) return true;

      if (match === undefined) matched = undefined;
    }

    return matched;
  };
}

/** Exclusions skip this override, leaving the previous setting in force. */
export function matchesOverride({ files, excludeFiles }: Override) {
  const includes = matcher(files);

  if (excludeFiles === undefined) return includes;

  const excludes = matcher(excludeFiles);

  return (file: string) => {
    const included = includes(file);

    if (included === false) return false;

    const excluded = excludes(file);

    if (excluded === true) return false;

    return excluded === undefined ? undefined : included;
  };
}
