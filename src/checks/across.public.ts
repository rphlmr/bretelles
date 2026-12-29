import type { Source } from "../engine/model/contract.public.ts";
import type { ImportPredicate } from "./import-check.public.ts";
import type { ImportSite } from "./site.public.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import { groups, type GroupBy } from "./groups.ts";
import { noImports } from "./imports.public.ts";

/** A resolved import of a file belonging to a different group. */
export interface GroupImport extends ImportSite {
  /** The target is always indexed for a crossing. */
  readonly to: Source;
  /** Importing group, or the importer path when it has no group. */
  readonly caller: string;
  /** Group that contains the target. */
  readonly owner: string;
  /** Look up another file using these same boundaries. */
  readonly ownerOf: (file: string) => string | undefined;
}

/**
 * Check only imports entering another owner. Imports within the same owner and
 * imports of ungrouped files are skipped. Return the same result as noImports.
 * @example importsAcross("src/*", ({ owner }) => owner === "src/secrets")
 */
export function importsAcross(
  groupBy: GroupBy,
  inspect: (site: GroupImport) => boolean | ReturnType<ImportPredicate>,
): ImportPredicate {
  assertVisitor(inspect);
  const owners = groups(groupBy);

  return noImports((site) => {
    const { project, from, to } = site;

    if (!to) return;

    const ownerOf = owners(project);
    const owner = ownerOf(to.file);

    if (!owner) return;

    const caller = ownerOf(from.file);

    if (caller === owner) return;

    return inspect({ ...site, to, caller: caller ?? from.file, owner, ownerOf });
  });
}
