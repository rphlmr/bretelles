import { posix } from "node:path";
import * as z from "zod";
import { booleanResult, isSynchronous } from "../engine/config/validation.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";

/** One or more root-relative globs. */
export type Patterns = string | readonly string[];
export const text = z.string().trim().min(1);
export const path = text.refine(
  (value) => !/^(?:!|\/|[A-Za-z]:)|\\|\0/.test(value) && !value.split("/").includes(".."),
  "Expected a project-relative path or glob.",
);
export const paths = z.union([path, z.array(path).min(1)]);
export function list<T>(values: T | T[]): T[] {
  return Array.isArray(values) ? values : [values];
}

export function isGlob(pattern: string) {
  return /[*?[\]{}()]/.test(pattern);
}

export function files(patterns: string | string[]) {
  const matchers = list(patterns).map((pattern) => {
    const glob = pattern.replace(/^\.\//, "");
    return isGlob(glob)
      ? (file: string) => posix.matchesGlob(file, glob)
      : (file: string) => file === glob;
  });
  const cache = new Map<string, boolean>();

  return (file: string) => {
    const previous = cache.get(file);

    if (previous !== undefined) return previous;

    const matches = matchers.some((match) => match(file));
    cache.set(file, matches);

    return matches;
  };
}

/** A predicate for a file classification that cannot be expressed as a glob. */
export type FileCheck = (file: string, project: PluginProject) => boolean;
/** Pass globs for static paths or a predicate for a project-specific boundary. */
export type FileSelector = Patterns | FileCheck;

export const predicate = z.custom<FileCheck>(
  isSynchronous,
  "Expected a synchronous file predicate.",
);
export const selector = z.union([paths, predicate]);

export function selectFiles(input: z.output<typeof selector>): FileCheck {
  if (typeof input !== "function") return files(input);

  return (file, project) => booleanResult(input(file, project), "a file predicate");
}

export function fileScope({
  from,
  except,
}: {
  from?: z.output<typeof selector> | undefined;
  except?: z.output<typeof selector> | undefined;
}): FileCheck {
  const included = from ? selectFiles(from) : undefined;
  const allowed = except ? selectFiles(except) : undefined;

  return (file, project) => (!included || included(file, project)) && !allowed?.(file, project);
}
