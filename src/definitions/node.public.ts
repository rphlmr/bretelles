import { realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";

/** Search local installations in Node order, without relying on package exports or NODE_PATH. */
export function* dependencyFolders(root: string) {
  for (let folder = realpathSync(root); ; folder = dirname(folder)) {
    const candidate = join(folder, "node_modules");

    if (
      basename(folder) !== "node_modules" &&
      statSync(candidate, { throwIfNoEntry: false })?.isDirectory()
    )
      yield candidate;

    if (dirname(folder) === folder) return;
  }
}

export function installedPackage(root: string, name: string) {
  for (const directory of dependencyFolders(root)) {
    const path = join(directory, name);

    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) return realpathSync(path);
  }

  throw new Error(`Cannot find installed package "${name}" from ${root}.`);
}

/** Bun's --bun mode prepends a directory where the node executable points back to Bun. */
export function nodeEnvironment() {
  const path = process.env.PATH?.split(delimiter)
    .filter((directory) => directory !== process.env.npm_node_execpath)
    .join(delimiter);

  return { ...process.env, PATH: path };
}
