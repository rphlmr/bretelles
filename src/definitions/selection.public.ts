import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import type { LinterReport } from "../linters.ts";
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

// A custom adapter may own virtual files. Validate its inventory lexically.
function reportedPath(label: string, value: string) {
  const path = typeof value === "string" ? value.split(sep).join("/") : "";
  const file = posix.normalize(path);

  if (
    /^(?:[A-Za-z]:|\/)|[\\\0]/.test(file) ||
    /(?:^|\/)\.{0,2}$/.test(path) ||
    file === "." ||
    file === ".." ||
    file.startsWith("../")
  )
    throw new Error(`${label} must provide project-relative file paths in checkedFiles.`);

  return file;
}

/** Validate each host before checking the union of the paths they covered. */
export function checkedReports<T extends LinterReport & { name?: string }>({
  root,
  scope,
  reports,
  label = "Bretelles",
}: {
  root: string;
  scope: readonly string[];
  reports: readonly T[];
  label?: string;
}) {
  const paths = scope.map((path) => pathIn(root, path));
  const results = reports.map((report) => {
    const host = report.name ?? label;
    const { checked, checkedFiles } = report;

    if (!Number.isSafeInteger(checked) || checked < 0)
      throw new Error(`${host} must report a non-negative integer in checked.`);

    if (checkedFiles === undefined && !paths.length) return report;

    if (!Array.isArray(checkedFiles))
      throw new Error(
        `${host} must report checkedFiles for a targeted check. Use [] if none matched.`,
      );

    const files = new Set(Array.from(checkedFiles, (file) => reportedPath(host, file)));

    if (files.size > checked)
      throw new Error(`${host} reported more distinct paths in checkedFiles than it checked.`);

    const inventory = [...files];

    if (!paths.length) return { ...report, checkedFiles: inventory };

    const direct = selectedFiles({ label: host, paths, inventory, requireAll: false });

    return { ...report, checkedFiles: [...direct] };
  });

  if (paths.length) {
    selectedFiles({
      label,
      inventory: results.flatMap((report) => report.checkedFiles ?? []),
      paths,
    });
  } else if (!results.some((report) => report.checked > 0)) {
    throw new Error(`${label} checked no files.`);
  }

  return results;
}
