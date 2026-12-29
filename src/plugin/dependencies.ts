import { importers, withRelatedFiles } from "./scope.public.ts";
import { importsAcross as across } from "../checks/across.public.ts";
import type { ImportPredicate } from "../checks/import-check.public.ts";
import * as checks from "../checks/imports.public.ts";
import { publicEntries as entries } from "../checks/public-entries.public.ts";
import { assertVisitor, handleInvalidPromise } from "../engine/config/sync.public.ts";
import { booleanResult } from "../engine/config/validation.public.ts";
import { importSite, type ImportSite } from "../checks/site.public.ts";
import type { PluginFile, PluginRule, ProjectIssue, SyntaxNode } from "./contract.ts";
import { diagnosticMessage, reportAt } from "./diagnostics.public.ts";
import { hasInventory } from "./modules.public.ts";

// Always visit the importer so the host applies its overrides and inline directives.
function* sites({ file, project }: PluginFile) {
  if (!project.files.has(file)) return;

  const selected = project.selected.has(file);
  hasInventory(project);
  const from = project.sources.get(file);

  if (!from) throw new Error(`Unindexed importer "${file}".`);

  for (const edge of project.modules.get(file)?.dependencies ?? []) {
    const local = edge.resolution === "source" || edge.resolution === "package_export";
    const to = local && edge.target ? project.sources.get(edge.target) : undefined;

    if (selected || (to && project.selected.has(to.file)))
      yield importSite(project, { from, edge, to });
  }
}

function inspectImport(test: ImportPredicate, site: ImportSite): ProjectIssue | undefined {
  const result = test(site);

  if (result === undefined) return;

  const related = site.project.selected.has(site.from.file) ? undefined : site.to?.file;

  if (typeof result === "string")
    return { at: site.edge, related, message: diagnosticMessage(result) };

  handleInvalidPromise(result);

  if (result && ("review" in result || "key" in result))
    throw new TypeError("Use a separate native rule for a different severity or identity.");

  const message = diagnosticMessage(result?.message);

  return {
    at: site.edge,
    related,
    message,
    ...(result.guideline !== undefined && { guideline: diagnosticMessage(result.guideline) }),
  };
}

const predicates = new WeakMap<PluginRule["create"], ImportPredicate>();

function native<Args extends unknown[]>(build: (...args: Args) => ImportPredicate) {
  return (...args: Args): PluginRule["create"] => {
    const inspect = build(...args);
    const create: PluginRule["create"] = (context, input) => ({
      Program() {
        for (const site of sites(input)) {
          const report = inspectImport(inspect, site);

          if (report) reportAt(context, report);
        }
      },
    });
    predicates.set(create, inspect);

    return withRelatedFiles(create, importers);
  };
}

/** Forbid a runtime dependency, including aliases and opaque access. Use as a native rule's create. */
export const noRuntimeImport = native(checks.noRuntimeImport);
/** Forbid selected imports or return one message per indexed dependency, including external targets. */
export const noImports = native(checks.noImports);
/** Bind importer globs once before specifying a restriction. */
export function importsFrom(...args: Parameters<typeof checks.importsFrom>) {
  return native(checks.importsFrom(...args));
}

/** Limit imports to allowed targets, optionally permitting dependencies within the same owner. */
export const onlyImports = native(checks.onlyImports);
/** Restrict access to a module or binding to selected callers. */
export const onlyImportedBy = native(checks.onlyImportedBy);
/** Check each import entering a different owner. Includes ungrouped callers. */
export const importsAcross = native(across);
/** Restrict imports between owners to their public entries and suggest an unambiguous entry to inspect. */
export const publicEntries = native(entries);

interface Selection {
  readonly active: Map<number, ImportPredicate>;
  reports?: Map<number, ProjectIssue[]>;
}

/**
 * Prefer the first enabled rule per dependency. Order comes from this list, never the order
 * of the native configuration. Each winner reports under its own ID and configured severity.
 * Unrelated rules and groups are independent. Requires indexed import helpers such as noImports.
 */
export function firstMatchingImport<const Name extends string>(
  rules: readonly (PluginRule<Name> | readonly PluginRule<Name>[])[],
  { include }: { readonly include?: (site: ImportSite) => boolean } = {},
): readonly PluginRule<Name>[] {
  if (include) assertVisitor(include);

  const selections = new WeakMap<SyntaxNode, Selection>();
  function choose(input: PluginFile, selection: Selection) {
    const reports = new Map<number, ProjectIssue[]>();
    const ordered = [...selection.active].toSorted(([a], [b]) => a - b);

    for (const site of sites(input)) {
      if (include && !booleanResult(include(site), "the import group filter")) continue;

      for (const [rank, inspect] of ordered) {
        const report = inspectImport(inspect, site);

        if (!report) continue;

        const winners = reports.get(rank) ?? [];
        winners.push(report);
        reports.set(rank, winners);
        break;
      }
    }

    return reports;
  }

  return rules.flat().map((rule, rank) => {
    const inspect = predicates.get(rule.create);

    if (!inspect) throw new TypeError(`Use an indexed import helper for "${rule.name}".`);

    return {
      ...rule,
      create: withRelatedFiles((context, input) => {
        return {
          Program(node) {
            let selection = selections.get(node);

            if (!selection) {
              selection = { active: new Map() };
              selections.set(node, selection);
            }

            selection.active.set(rank, inspect);
          },
          "Program:exit"(node) {
            const selection = selections.get(node);

            if (!selection) throw new Error("Missing Program visit for ordered import checks.");

            selection.reports ??= choose(input, selection);

            for (const issue of selection.reports.get(rank) ?? []) reportAt(context, issue);
          },
        };
      }, importers),
    };
  });
}
