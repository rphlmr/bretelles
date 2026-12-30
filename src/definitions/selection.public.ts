import { isAbsolute, relative, resolve, sep } from "node:path";
import { parent } from "../engine/ownership/contract.public.ts";

export function pathIn(root: string, file: string) {
  const path = relative(root, resolve(root, file));

  if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`))
    throw new Error(`Lint path outside the project: ${file}`);

  return path.split(sep).join("/");
}

// Match both explicit files and directory requests. A check must cover every
// request, even when the host only reports diagnostics from unrelated files.
export function selectedFiles({
  label,
  inventory,
  paths,
  requireAll = true,
}: {
  label: string;
  inventory: readonly string[];
  paths: readonly string[];
  requireAll?: boolean;
}) {
  const requested = new Set(paths);
  const missing = new Set(paths);
  const files = new Set<string>();

  for (const file of inventory) {
    for (let path = file; ; path = parent(path)) {
      if (requested.has(path)) {
        missing.delete(path);
        files.add(file);
      }

      if (!path) break;
    }
  }

  if (requireAll)
    for (const path of missing) throw new Error(`${label} checked no files under "${path}".`);

  return files;
}

/** Only a file the native host actually checked can cover an explicit request. */
export function assertCoverage({
  root,
  scope,
  reports,
}: {
  root: string;
  scope: readonly string[];
  reports: readonly { checkedFiles?: readonly string[] }[];
}) {
  if (!scope.length || !reports.some((report) => report.checkedFiles)) return;

  selectedFiles({
    label: "Bretelles",
    inventory: reports.flatMap((report) => report.checkedFiles ?? []),
    paths: scope.map((path) => pathIn(root, path)),
  });
}
