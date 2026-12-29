import { resolve } from "node:path";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import type { Source } from "../model/contract.public.ts";

export function createOverlay({
  root,
  sources,
  edits,
}: {
  root: string;
  sources: ReadonlyMap<string, Source>;
  edits: Readonly<Record<string, string>>;
}) {
  const files = new Map<string, string>();

  for (const [file, text] of Object.entries(edits)) {
    const source = sources.get(file);

    if ((!source?.analyzed && !source?.importsOnly) || source?.pathOnly || typeof text !== "string")
      throw new Error(`Edit an existing analyzed source with a text value: ${file}`);

    files.set(resolve(root, file), text);
  }

  const unread = new Set(files.keys());
  const fs: FileSystemCallbacks = {
    fileExists: serverFS.useOS,
    directoryExists: serverFS.useOS,
    getAccessibleEntries: serverFS.useOS,
    realpath: serverFS.useOS,
    stat: serverFS.useOS,
    writeFile: serverFS.error,
    removeFile: serverFS.error,
    readFile(name) {
      const file = resolve(name);
      unread.delete(file);

      return files.get(file) ?? serverFS.useOS;
    },
  };

  return {
    fs,
    verify() {
      if (unread.size)
        throw new Error(`The compiler skipped edited sources: ${[...unread].join(", ")}`);
    },
  };
}
