import type { Report, StringLiteralSite } from "../engine/model/contract.ts";
import type { Project } from "./project.public.ts";
import type { Scan } from "./inspection.ts";
import type { FileSelector } from "./contract.ts";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { assertRecord, FileSelectorSchema, matchesFile } from "./contract.ts";
import { inspectBoundRule } from "./inspection.ts";

/** Collect strings and static template prefixes in the same scan, keeping source text out of reports. */
export function inspectWithStringLiterals(
  project: Project,
  options: Scan & { readonly from?: FileSelector } = {},
): { readonly report: Report; readonly literals: readonly StringLiteralSite[] } {
  assertRecord(options, "literal inspection options");
  const { from, ...scan } = options;
  const selector = "from" in options ? parseDefinition(FileSelectorSchema, from) : undefined;
  const literals: StringLiteralSite[] = [];
  const report = project[inspectBoundRule](scan, {
    strings: { matches: (source) => !selector || matchesFile(selector, source), sites: literals },
  });
  return { report, literals };
}
