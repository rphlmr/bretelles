import { capture } from "../definitions/output.public.ts";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import * as z from "zod";

import { ProjectPathSchema } from "../definitions/contract.public.ts";

export const RootSchema = z.string().trim().min(1).default(".");

// Fixture paths are data. Never populate a repository or a dependency tree from fixture text.
export const FixturePathSchema = ProjectPathSchema.refine(
  (path) => !path.split("/").some((part) => [".git", "node_modules"].includes(part.toLowerCase())),
  "Use a source path outside .git and node_modules.",
);

export function localFile(root: string, file: string) {
  const path = realpathSync(join(root, file));
  const inside = relative(root, path);

  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error(`Expected ${file} to stay inside the project.`);
  }

  return path;
}

export function writeFile(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { flag: "wx" });
}

export function runNode({
  root,
  args,
  exit = 0,
  searchPath,
}: {
  root: string;
  args: string[];
  exit?: number;
  searchPath?: string;
}) {
  using result = capture({
    program: process.execPath,
    args,
    root,
    env: {
      ...process.env,
      NODE_TEST_CONTEXT: undefined,
      NODE_PATH: undefined,
      NODE_OPTIONS: undefined,
      ...(searchPath ? { PATH: searchPath } : {}),
    },
    timeout: 60_000,
  });

  if (result.error) {
    throw result.error;
  }

  const stdout = result.text(args[0] ?? "Node", "Check a smaller fixture.");

  if (result.status !== exit) {
    throw new Error(
      `Expected exit ${exit}, got ${result.status ?? result.signal} for ${args[0]}.\n${stdout}${result.stderr}`,
    );
  }

  return stdout;
}
