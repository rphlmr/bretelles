import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import type { Phase } from "../engine/model/contract.public.ts";
import { matchesImport } from "../project.ts";
import type { ImportPredicate } from "./import-check.public.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import { grouping, groups, type GroupBy } from "./groups.ts";
import {
  exception,
  inspectImports,
  type ImportCheck,
  type ImportException,
} from "./import-check.public.ts";
import {
  compileTarget,
  moduleTarget,
  targetSchema,
  type ImportTarget,
  type ModuleTarget,
} from "./import-targets.ts";
import {
  list,
  paths,
  selector,
  selectFiles,
  text,
  type FileSelector,
  type Patterns,
} from "./patterns.ts";

/** A single import boundary. File paths and globs use forward slashes relative to the project root. */
export interface ImportRestriction {
  /** Files containing the import. */
  readonly from: FileSelector;
  /** Report once per declaration if any target matches. */
  readonly to: ImportTarget | readonly ImportTarget[];
  /** Allowed importer globs or an exception for a particular import. */
  readonly except?: ImportException;
  /** Match the declaration's phase, or the selected member's phase for a named target. Omit for both. */
  readonly phase?: Phase;
}

/** Match a runtime dependency by original specifier or resolved source file. */
export interface RuntimeImport {
  /** Limit importing files by path or predicate. Omit for all importers. */
  readonly from?: FileSelector;
  /** Exact module specifiers or resolved file paths. Supply both for aliases. */
  readonly to: string | readonly string[];
  /** Original export names before aliasing. Omit to match the whole module. */
  readonly member?: string | readonly string[];
  /** Allowed importer globs or an exception for a particular import. */
  readonly except?: ImportException;
}

const exactNames = z.union([text, z.array(text).min(1)]);
const runtimeImport = z.strictObject({
  from: selector.optional(),
  to: exactNames,
  member: exactNames.optional(),
  except: exception.optional(),
});
const restriction = z.strictObject({
  from: selector,
  to: z.union([targetSchema, z.array(targetSchema).min(1)]),
  except: exception.optional(),
  phase: z.enum(["runtime", "type"]).optional(),
});

/**
 * Bind a set of importer globs once, then use the returned function to build a rule's run.
 * @example const fromViews = importsFrom("src/views/**")
 */
export function importsFrom(patterns: Patterns) {
  const matches = selectFiles(parseDefinition(paths, patterns));
  return (inspect: ImportCheck): ImportPredicate => {
    assertVisitor(inspect);
    return inspectImports((site) => matches(site.from.file, site.project) && inspect(site));
  };
}

/**
 * Forbid runtime imports or re-exports, including opaque access. Ignore type-only members.
 * Select importers with globs or predicates. Match `to` exactly, like `importsRuntime`.
 * @example noRuntimeImport({ from: "src/views/**", to: "store", member: "save", except: "src/views/actions/**" })
 */
export function noRuntimeImport(options: RuntimeImport): ImportPredicate {
  const parsed = parseDefinition(runtimeImport, options);
  const matches = parsed.from && selectFiles(parsed.from);

  return inspectImports(
    ({ from, project, importsRuntime }) =>
      (!matches || matches(from.file, project)) && importsRuntime(parsed.to, parsed.member),
    parsed.except,
  );
}

/**
 * Forbid direct imports, including re-exports, with a selector or a per-import check.
 * @example noImports({ from: "src/pages/**", to: "src/db/**" })
 * @example noImports(({ importsRuntime }) => importsRuntime("store", "open"))
 */
export function noImports(options: ImportRestriction | ImportCheck): ImportPredicate {
  if (typeof options === "function") return inspectImports(options);

  const parsed = parseDefinition(restriction, options);
  const matchesImporter = selectFiles(parsed.from);
  const { phase, to } = parsed;
  const targets = list(to).map(compileTarget);

  return inspectImports((site) => {
    const { edge, project } = site;

    if (!matchesImporter(edge.file, project)) return;

    for (const { member, matches } of targets) {
      if (!matches(site)) continue;

      if (!member) {
        if (!phase || phase === edge.phase) return `Imports "${edge.specifier}".`;

        continue;
      }

      const query = { member, ...(phase && { phase }) };

      if (matchesImport(edge, query)) return `Imports ${member} from "${edge.specifier}".`;

      if (matchesImport(edge, { ...query, includeOpaque: true }))
        return `Cannot exclude access to ${member} through "${edge.specifier}".`;
    }

    return undefined;
  }, parsed.except);
}

/**
 * Reserve a direct dependency for specific callers. Includes type imports. A single
 * literal caller present in the project is shown with the diagnostic.
 * @example onlyImportedBy("src/db.ts", ["src/queries/**", "src/migrate.ts"])
 */
export function onlyImportedBy(
  target: ImportTarget | readonly ImportTarget[],
  callers: ImportException,
): ImportPredicate {
  return noImports({ from: () => true, to: target, except: callers });
}

/** Allowed dependencies of a portable module or group. Type dependencies count too. */
export interface ImportAllowance {
  /** Check only these importers. */
  readonly from: FileSelector;
  /** Permitted whole modules. Member-level allowances could hide other names in a mixed import. */
  readonly to: ModuleTarget | readonly ModuleTarget[];
  /** Also allow dependencies within each group. Two ungrouped files are not a group. */
  readonly allowWithin?: GroupBy;
}

const allowance = z.strictObject({
  from: selector,
  to: z.union([moduleTarget, z.array(moduleTarget).min(1)]),
  allowWithin: grouping.optional(),
});

/**
 * Reject imports outside an explicit set, including re-exports. Unresolved imports must match an explicit module target.
 * @example onlyImports({from: "core/**", to: ["core/**", { specifier: "zod" }]})
 */
export function onlyImports(options: ImportAllowance): ImportPredicate {
  const { from, to, allowWithin } = parseDefinition(allowance, options);
  const included = selectFiles(from);
  const targets = list(to).map(compileTarget);
  const owners = allowWithin === undefined ? undefined : groups(allowWithin);

  return inspectImports((site) => {
    if (!included(site.from.file, site.project)) return;

    if (owners && site.to) {
      const ownerOf = owners(site.project);
      const owner = ownerOf(site.from.file);

      if (owner && owner === ownerOf(site.to.file)) return;
    }

    return !targets.some((target) => target.matches(site));
  });
}
