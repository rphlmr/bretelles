import { indexedImports } from "./scope.public.ts";
import { importsAcross as across } from "../checks/across.public.ts";
import type { ImportPredicate } from "../checks/import-check.public.ts";
import * as checks from "../checks/imports.public.ts";
import { publicEntries as entries } from "../checks/public-entries.public.ts";
import { assertVisitor, handleInvalidPromise } from "../engine/config/sync.public.ts";
import { booleanResult } from "../engine/config/validation.public.ts";
import { importSite, type ImportSite } from "../checks/site.public.ts";
import type { HelperRule, PluginFile, ProjectIssue, RuleFactory, SyntaxNode } from "./contract.ts";
import { diagnosticMessage, reportAt } from "./diagnostics.public.ts";
import { localTarget } from "../engine/model/contract.public.ts";
import { hasInventory } from "./modules.public.ts";
import { componentVisit, importVisit } from "./component.ts";

// Always visit the importer so the host applies its overrides and inline directives.
function* sites(input: PluginFile) {
  const { file, project } = input;

  if (!project.files.has(file)) return;

  const selected = project.selected.has(file);
  hasInventory(project);
  const from = project.sources.get(file);

  if (!from) throw new Error(`Unindexed importer "${file}".`);

  for (const edge of project.modules.get(file)?.dependencies ?? []) {
    const target = localTarget(project, edge);
    const to = target ? project.sources.get(target) : undefined;

    if (!selected && (!to || !project.selected.has(to.file))) continue;

    const visit = componentVisit(input);

    if (visit && !visit.local(edge)) continue;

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

// A rule package can have its own installation of the SDK. Only share the
// immutable predicate. Active rules and reports belong to this visitor's run.
const predicate = Symbol.for("bretelles.importPredicate.v1");
type ImportFactory = RuleFactory & { readonly [predicate]?: ImportPredicate };

function native<Args extends unknown[]>(build: (...args: Args) => ImportPredicate) {
  return (...args: Args): RuleFactory => {
    const inspect = build(...args);
    const create: RuleFactory = (context, input) => ({
      Program() {
        importVisit(context, input);

        for (const site of sites(input)) {
          const report = inspectImport(inspect, site);

          if (report) reportAt({ context, input }, report);
        }
      },
    });
    Object.defineProperty(create, predicate, { value: inspect });

    return indexedImports(create);
  };
}

/** Forbid a runtime dependency, including aliases and opaque access. */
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
  rules: readonly (HelperRule<Name> | readonly HelperRule<Name>[])[],
  { include }: { readonly include?: (site: ImportSite) => boolean } = {},
): readonly HelperRule<Name>[] {
  if (include) assertVisitor(include);

  const registrations = new WeakMap<SyntaxNode, Map<string | object, Selection>>();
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

  return rules.flat().map((entry, rank) => {
    const inspect = (entry.rule as ImportFactory)[predicate];

    if (!inspect) throw new TypeError(`Use an indexed import helper for "${entry.name}".`);

    return {
      ...entry,
      rule: indexedImports((context, input) => {
        // A single Program can run the same plugin under multiple aliases.
        const namespace = context.id?.includes("/")
          ? context.id.slice(0, context.id.lastIndexOf("/"))
          : input.session;
        return {
          Program(node) {
            importVisit(context, input);

            const groups = registrations.get(node) ?? new Map<string | object, Selection>();
            const selection = groups.get(namespace) ?? {
              active: new Map<number, ImportPredicate>(),
            };
            selection.active.set(rank, inspect);
            groups.set(namespace, selection);
            registrations.set(node, groups);
          },
          "Program:exit"(node) {
            const selection = registrations.get(node)?.get(namespace);

            if (!selection) throw new Error("Missing Program visit for ordered import checks.");

            selection.reports ??= choose(input, selection);

            for (const issue of selection.reports.get(rank) ?? [])
              reportAt({ context, input }, issue);
          },
        };
      }),
    };
  });
}
