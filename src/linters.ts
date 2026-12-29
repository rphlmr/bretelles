import { isDeepStrictEqual } from "node:util";
import type { SourceOptions } from "./engine/scan.public.ts";
import type { SharedProject } from "./plugin/snapshot.public.ts";
import type { Finding } from "./diagnostics.ts";
import { isSynchronous } from "./engine/config/validation.public.ts";

/** A normalized native diagnostic. The project guideline takes precedence over any advice in the native message. */
export interface LinterFinding extends Finding {
  /** Name of the adapter that produced the finding. Prefix the rule with this name for `bretelles rules`. */
  readonly linter: string;
  /** The linter owns severity and the original diagnostic. The project owns the guideline. */
  readonly severity: "info" | "warning" | "error";
  /** Unmodified native evidence, including any linter-specific suggestions. Use `guideline` for project policy. */
  readonly original: { readonly message: string; readonly help?: string | null | undefined };
}

/** The complete result of one native check, including unmapped findings. */
export interface LinterReport {
  /** Number of files inspected by the native linter. */
  readonly checked: number;
  /** All native errors, warnings and informational diagnostics in report order. */
  readonly findings: readonly LinterFinding[];
  /** Advice about the integration, independent of the native linter's exit status. */
  readonly configWarnings?: readonly string[];
  /** Inline directives caught by strict mode without an equivalent blocking native diagnostic. */
  readonly suppressions?: readonly Finding[];
  /** Whether the command, warning policy or strict check failed. Throw when a check cannot complete. */
  readonly failed: boolean;
}

/** Project advice for a native rule. An annotation never turns a rule on or changes severity. */
export interface Guidance {
  /** Rule identifier as understood by the native linter, without the adapter prefix. */
  readonly name: string;
  /** Preferred project action shown by `bretelles rules` and on matching diagnostics. Takes precedence over native suggestions. */
  readonly guideline: string;
}

/** Linters inspect the checkout on disk. They own their inventory and run once per CLI check. */
export interface Linter {
  /** Unique prefix for linter diagnostics, for example `oxlint`. */
  readonly name: string;
  /** Project guidance, available before running the linter or scanning files. */
  readonly guidance?: readonly Guidance[];
  /** Whether this adapter checks the native file selection for inline suppression directives. */
  readonly supportsStrict?: boolean;
  /** Resolve plugins in a trusted checkout. Listing rules reads only the root configuration. */
  readonly prepare?: (root: string, mode: "rules" | "check") => Linter;
  /** Shared source index requested by the registered plugins in a prepared checkout. */
  readonly sources?: SourceOptions;
  /** Run once in the trusted checkout. An empty scope requests a full native lint pass. */
  readonly run: (input: {
    root: string;
    scope: readonly string[];
    snapshot?: SharedProject;
    /** Pass the project setting here. Direct calls without a config return the raw lint report. */
    strict?: boolean;
  }) => LinterReport;
}

/** All participants in a shared scan must use the same source selection. */
export function sharedSources(options: readonly (SourceOptions | undefined)[]) {
  const sources = options.find((option) => option !== undefined);

  for (const option of options) {
    if (option && !isDeepStrictEqual(option, sources))
      throw new Error(
        "Use the same sources for all plugins sharing the Bretelles index, or provide a custom project loader.",
      );
  }

  return sources;
}

export const noLintDisable = {
  name: "bretelles/no-lint-disable",
  guideline: "Fix the cause of the lint finding. Remove the suppression directive.",
};

export function validateLinters(linters: readonly [Linter, ...Linter[]]) {
  if (!Array.isArray(linters) || !linters.length)
    throw new TypeError("Provide at least one linter in linters.");

  const names = new Set<string>();

  for (const linter of linters) {
    if (
      !linter ||
      typeof linter.name !== "string" ||
      !linter.name.trim() ||
      !isSynchronous(linter.run)
    )
      throw new TypeError("A linter needs a name and a synchronous run function.");

    if (names.has(linter.name)) throw new Error(`Duplicate linter "${linter.name}".`);

    names.add(linter.name);
  }
}
