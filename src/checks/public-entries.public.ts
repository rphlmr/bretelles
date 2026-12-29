import * as z from "zod";
import {
  booleanResult,
  isSynchronous,
  parseDefinition,
} from "../engine/config/validation.public.ts";
import type { Dependency, Selection } from "../engine/model/contract.public.ts";
import type { ImportPredicate } from "./import-check.public.ts";
import { importsAcross, type GroupImport } from "./across.public.ts";
import { getConsumers } from "./incoming.public.ts";
import { grouping, type GroupBy } from "./groups.ts";
import { files, paths, type Patterns } from "./patterns.ts";

type Except = (site: GroupImport) => boolean;

/** Restrict how callers outside a group reach its files, including via type imports and re-exports. */
export interface PublicEntries {
  /** Root-relative folder globs or the same owner function used by noCycles. */
  readonly groupBy: GroupBy;
  /** Root-relative file globs for the entry points that other groups may import. */
  readonly entries: Patterns;
  /** Allow an otherwise private import, for example a declared workspace export. */
  readonly except?: Except;
}

const schema = z.strictObject({
  groupBy: grouping,
  entries: paths,
  except: z.custom<Except>(isSynchronous, "Expected a synchronous exception.").optional(),
});

/**
 * Report a resolved import of a private file from outside its owner. An ungrouped
 * caller is external to every owner. An ungrouped target has no boundary.
 * When a single public entry imports the same named binding, the diagnostic
 * directs the reader there to check its contract. It never rewrites an import.
 * @example publicEntries({groupBy: "src/features/*", entries: apiFiles})
 */
export function publicEntries(options: PublicEntries): ImportPredicate {
  const { groupBy, entries, except } = parseDefinition(schema, options);
  const entry = files(entries);

  return importsAcross(groupBy, (site) => {
    const { edge, caller, owner, to } = site;

    if (entry(to.file)) return;

    if (except && booleanResult(except(site), "the publicEntries exception")) return;

    return {
      message: `${caller} cannot access a private file of ${owner}. Found ${edge.specifier}`,
      guideline:
        entryHint(site, entry) ?? `Check the public API of ${owner}. Keep ${to.file} private.`,
    };
  });
}

// A shared import is a lead for the reader, never evidence that two APIs are interchangeable.
function entryHint(site: GroupImport, entry: (file: string) => boolean) {
  const { edge, ownerOf, owner, project, to } = site;
  const requested = edge.selections.filter(({ name }) => name !== null && name !== "default");

  if (requested.length === 0) return;

  let candidate: { names: string[]; use: Dependency; shared: Selection[] } | undefined;

  for (const use of getConsumers(project, { file: to.file })) {
    if (use.kind !== "import" || !entry(use.file) || ownerOf(use.file) !== owner) continue;

    const module = project.modules.get(use.file);

    if (!module) continue;

    const shared = use.selections.filter(
      ({ name, phase }) =>
        requested.some((s) => s.name === name && s.phase === phase) &&
        !module.forwards.some((f) => f.dependency === use && f.member.name === name),
    );

    if (!shared.length) continue;

    const names = [...module.declarations].filter(
      (name) => !module.forwards.some((f) => f.exported === name),
    );

    if (!names.length) continue;

    if (candidate && candidate.use.file !== use.file) return;

    candidate ??= { names, use, shared };
  }

  if (!candidate) return;

  const { names, use, shared } = candidate;
  const imports = shared.map((s) => (s.phase === "type" ? `type ${s.name}` : s.name)).join(", ");
  const exports = names.length <= 3 ? ` It declares ${names.join(", ")}.` : "";

  return `Inspect ${use.file}:${use.line}. This entry imports ${imports}.${exports}`;
}
