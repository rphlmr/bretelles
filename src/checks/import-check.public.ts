import * as z from "zod";
import { booleanResult, isSynchronous } from "../engine/config/validation.public.ts";
import type { ImportSite } from "./site.public.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import { files, isGlob, list, paths, type Patterns } from "./patterns.ts";

/** Exempt importer paths with globs or inspect the matching import, including its type or runtime phase. */
export type ImportException = Patterns | ((site: ImportSite) => boolean);

export const exception = z.union([
  paths,
  z.custom<(site: ImportSite) => boolean>(
    isSynchronous,
    "Expected a synchronous import exception.",
  ),
]);

type Result = string | { readonly message: string; readonly guideline?: string } | undefined;

/** Return true for a standard import diagnostic or describe one specific violation. */
export type ImportCheck = (site: ImportSite) => boolean | Result;

function importException(except?: z.output<typeof exception>) {
  if (!except) return;

  if (typeof except === "function")
    return {
      allows: (site: ImportSite) => booleanResult(except(site), "an import exception"),
    };

  const callers = list(except);
  const matches = files(callers);
  const [first] = callers;

  return {
    allows: (site: ImportSite) => matches(site.from.file),
    caller:
      callers.length === 1 && first && !isGlob(first) ? first.replace(/^\.\//, "") : undefined,
  };
}

/** A pure decision on one dependency. The caller owns traversal, priority and reporting. */
export type ImportPredicate = (site: ImportSite) => Result;

export function inspectImports(
  inspect: ImportCheck,
  except?: z.output<typeof exception>,
): ImportPredicate {
  assertVisitor(inspect);
  const permitted = importException(except);
  const caller = permitted?.caller;

  return (site) => {
    const result = inspect(site);

    if (result === false || result === undefined || permitted?.allows(site)) return;

    const diagnostic = result === true ? `Imports "${site.edge.specifier}".` : result;

    if (typeof diagnostic === "string" && caller && site.project.modules.has(caller)) {
      return {
        message: diagnostic,
        guideline: `Inspect ${caller}, the caller permitted by this rule.`,
      };
    }

    return diagnostic;
  };
}
