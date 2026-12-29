import { parent, contains } from "./engine/ownership/contract.public.ts";

function lookup(folders: ReadonlySet<string>) {
  return (file: string, under?: string) => {
    const stop = under?.replace(/\/$/, "");

    if (stop && !contains(stop, file)) return undefined;

    for (let dir = parent(file); dir && dir !== stop; dir = parent(dir)) {
      if (folders.has(dir)) return dir;
    }

    return undefined;
  };
}

/** Index directories designated by a project. No file names or depths are assumed. */
export function directories(
  files: Iterable<string>,
  folderOf: (file: string) => string | undefined,
) {
  const roots = new Set<string>();
  const containers = new Set<string>();

  for (const file of files) {
    const folder = folderOf(file);

    if (!folder || folder === "." || roots.has(folder)) continue;

    roots.add(folder);

    for (let ancestor = parent(folder); ancestor; ancestor = parent(ancestor))
      containers.add(ancestor);
  }

  return {
    /** Find the closest marked directory containing this file, stopping before the given boundary. */
    nearest: lookup(roots),
    /** Find a common parent with nearby marked directories, for files without a marker of their own. */
    container: lookup(containers),
  };
}

/** Return the first directory below a source root, or that root itself for an immediate child file. */
export function childFolder(root: string, file: string): string {
  const folder = root.replace(/\/$/, "");

  if (!contains(folder, file)) throw new TypeError(`"${file}" is outside "${folder}".`);

  const local = file.slice(folder ? folder.length + 1 : 0);
  const slash = local.indexOf("/");

  if (slash < 0) return folder;

  return folder ? `${folder}/${local.slice(0, slash)}` : local.slice(0, slash);
}
