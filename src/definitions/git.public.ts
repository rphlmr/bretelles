import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import * as z from "zod";

import { parseDefinition } from "../engine/config/validation.public.ts";
import { isSource } from "../engine/ownership/contract.public.ts";
import { sourceGlobs } from "../engine/project/source-globs.public.ts";
import { capture } from "./output.public.ts";
import { standaloneConfigs } from "./contract.public.ts";
import { formatFor, formatList, type Format } from "../formats/contract.public.ts";

const InventorySchema = z.strictObject({
  formats: formatList.exactOptional(),
  root: z.string().min(1),
  signal: z.instanceof(AbortSignal).exactOptional(),
  exclude: z.array(z.string()).readonly().exactOptional(),
  pathsOnly: z.array(z.string()).readonly().exactOptional(),
  importsOnly: z.array(z.string()).readonly().exactOptional(),
});

interface GitFiles {
  /** Include files of the selected component formats. */
  readonly formats?: readonly Format[];
  /** Working directory passed to Git. Returned paths are relative to this directory. */
  readonly root: string;
  /** Stop before asking Git for files if this signal has been aborted. */
  readonly signal?: AbortSignal;
  /** Remove matches with the same root-relative globs as `sources.exclude`. */
  readonly exclude?: readonly string[];
  /** Include matching asset paths, without inspecting file contents. */
  readonly pathsOnly?: readonly string[];
  /** Include the root configuration if its imports are explicitly requested. */
  readonly importsOnly?: readonly string[];
}

/** A checkout can own a .git directory or a .git file pointing to a linked worktree. */
export function isGitCheckout(root: string) {
  let directory = realpathSync(root);

  while (true) {
    if (existsSync(join(directory, ".git"))) return true;

    const parent = dirname(directory);

    if (parent === directory) return false;

    directory = parent;
  }
}

/** List existing tracked and unignored new sources, relative to the selected root. */
export function listGitFiles(input: GitFiles) {
  const { root, signal, formats, ...filters } = parseDefinition(InventorySchema, input);
  signal?.throwIfAborted();
  const { include, pathsOnly: asset, importsOnly } = sourceGlobs(filters);

  // Git hooks may inherit a different index or worktree.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  using entries = capture({
    program: "git",
    root,
    env,
    args: [
      "-c",
      "core.fsmonitor=false",
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
    ],
  });

  if (entries.error) throw entries.error;

  if (entries.status !== 0)
    throw new Error(`git ls-files failed. ${entries.stderr || entries.signal}`);

  const selected: string[] = [];

  for (const file of entries.records("\0"))
    if (
      (!standaloneConfigs.includes(file) || importsOnly(file)) &&
      (isSource(file) || formatFor(file, formats) || asset(file)) &&
      include(file) &&
      statSync(join(root, file), { throwIfNoEntry: false })?.isFile()
    )
      selected.push(file);

  return selected;
}
