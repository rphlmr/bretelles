import { isBuiltin } from "node:module";
import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { matchesImport } from "../project.ts";
import type { ImportSite } from "./site.public.ts";
import {
  files,
  list,
  path,
  paths,
  predicate,
  selectFiles,
  text,
  type FileCheck,
  type Patterns,
} from "./patterns.ts";

/**
 * A plain glob or predicate requires an indexed destination. Use resolved to check
 * the raw specifier as a fallback, specifier for an exact name, packages for a
 * package and all subpaths, or builtin for Node modules.
 */
export type ModuleTarget =
  | string
  | FileCheck
  | { readonly resolved: Patterns }
  | { readonly specifier: string; readonly member?: never }
  | { readonly packages: Patterns }
  | { readonly builtin: true };

/** A whole module or a specific export. Aliases use the original name. Opaque imports are treated conservatively. */
export type ImportTarget =
  | ModuleTarget
  | { readonly file: string; readonly member: string }
  | { readonly specifier: string; readonly member?: string };

const packageName = text.regex(
  /^(?:@[^/*\s]+\/)?[^/*\s]+$/,
  "Use a package name without a subpath.",
);
const specifier = z.strictObject({ specifier: text });
export const moduleTarget = z.union([
  path,
  predicate,
  z.strictObject({ resolved: paths }),
  specifier,
  z.strictObject({ packages: z.union([packageName, z.array(packageName).min(1)]) }),
  z.strictObject({ builtin: z.literal(true) }),
]);
export const targetSchema = z.union([
  moduleTarget,
  z.strictObject({ file: path, member: text }),
  specifier.extend({ member: text.optional() }),
]);

/** Compile once so the same matcher can be used to forbid and to permit a module. */
export function compileTarget(value: z.output<typeof targetSchema>) {
  if (typeof value === "string" || typeof value === "function" || "file" in value) {
    const matches = selectFiles(typeof value === "object" ? value.file : value);
    return {
      member: typeof value === "object" ? value.member : undefined,
      matches: ({ to, project }: ImportSite) => !!to && matches(to.file, project),
    };
  }

  if ("resolved" in value) {
    const matches = files(value.resolved);
    return { member: undefined, matches: ({ resolved }: ImportSite) => matches(resolved) };
  }

  if ("specifier" in value)
    return {
      member: "member" in value ? value.member : undefined,
      matches: ({ edge }: ImportSite) => edge.specifier === value.specifier,
    };

  if ("builtin" in value)
    return { member: undefined, matches: ({ edge }: ImportSite) => isBuiltin(edge.specifier) };

  const names = list(value.packages);

  return {
    member: undefined,
    matches: ({ edge }: ImportSite) =>
      names.some((pkg) => edge.specifier === pkg || edge.specifier.startsWith(`${pkg}/`)),
  };
}

/**
 * Test a dependency against a file, package, builtin or original export name.
 * A named target also covers opaque access. Use matchesImport for phase-specific checks.
 * @example matchesTarget(site, { packages: ["react", "electron"] })
 */
export function matchesTarget(site: ImportSite, target: ImportTarget): boolean {
  const { member, matches } = compileTarget(parseDefinition(targetSchema, target));
  return matches(site) && (!member || matchesImport(site.edge, { member, includeOpaque: true }));
}
