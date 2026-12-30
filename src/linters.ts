import { isDeepStrictEqual } from "node:util";
import { formatFor, type Format } from "./formats/contract.public.ts";
import type { SourceOptions } from "./engine/scan.public.ts";
import type { PluginProject } from "./plugin/modules.public.ts";
import type { Finding } from "./diagnostics.ts";
import { isSynchronous } from "./engine/config/validation.public.ts";

export interface SharedProject {
  readonly project: PluginProject;
}

/** A normalized native diagnostic. The project guideline takes precedence over any advice in the native message. */
export interface LinterFinding extends Finding {
  /** Name of the adapter that produced the finding. Prefix the rule with this name for `bretelles rules`. */
  readonly linter: string;
  /** The linter owns severity and the original diagnostic. The project owns the guideline. */
  readonly severity: "info" | "warning" | "error";
  /** Unmodified native evidence, including any linter-specific suggestions. Use `guideline` for project policy. */
  readonly original: { readonly message: string; readonly help?: string | null | undefined };
}

/** Why a check failed without a blocking diagnostic. Counts apply to the requested scope. */
export type LinterFailure =
  | {
      readonly kind: "warning-limit";
      readonly limit: number;
      readonly count: number;
      /** True when the native limit counts warnings routed to reviews. */
      readonly includesReviews: boolean;
    }
  | { readonly kind: "native-exit"; readonly exitCode: number };

/** The complete result of one native check, including unmapped findings. */
export interface LinterReport {
  /** Total number of files inspected by the native linter, including extra reporters. */
  readonly checked: number;
  /** Root-relative files checked within the request. Required for every non-empty scope, even when empty ([]). */
  readonly checkedFiles?: readonly string[];
  /** Rule status over this selection when the caller requests discovery. */
  readonly guidance?: readonly Guidance[];
  /** All native errors, warnings and informational diagnostics in report order. */
  readonly findings: readonly LinterFinding[];
  /** Advice about the integration, independent of the native linter's exit status. */
  readonly configWarnings?: readonly string[];
  /** Inline directives caught by strict mode without an equivalent blocking native diagnostic. */
  readonly directives?: readonly Finding[];
  /** Whether the command, warning policy or strict check failed. Throw when a check cannot complete. */
  readonly failed: boolean;
  /** Present when a native check fails without a visible error or strict directive error. */
  readonly failure?: LinterFailure;
}

/** Project advice for a native rule. An annotation never turns a rule on or changes severity. */
export interface Guidance {
  /** Rule identifier as understood by the native linter, without the adapter prefix. */
  readonly name: string;
  /** Preferred project action shown by `bretelles rules` and on matching diagnostics. Takes precedence over native suggestions. */
  readonly guideline: string;
  /** Omitted in the unfiltered catalog. Unknown means the native settings were inconclusive. */
  readonly status?: "enabled" | "disabled" | "unknown";
  /** Present only when a single effective severity can be established. */
  readonly severity?: "error" | "warning";
  /** Present when a guided warning at this severity goes to reviews. Other lint policy still applies. */
  readonly review?: true;
  /** Selected native config relative to the checkout, when known and unique. */
  readonly configFile?: string;
}

/** Resolve plugins in the trusted checkout. Inspect reads source settings only. */
export type PrepareInput = {
  readonly root: string;
  readonly formats?: readonly Format[];
  readonly sources?: SourceOptions;
  /** Fix the inline configuration policy for this preparation. Omit it to defer the choice to run. */
  readonly strict?: boolean;
} & (
  | { readonly mode: "rules"; readonly file?: string; readonly scope?: never }
  | {
      readonly mode: "inspect";
      readonly file?: never;
      /** Use check discovery for a local scope, including []. Omitted for an external source root. */
      readonly scope?: readonly string[];
    }
  | ({
      readonly scope: readonly string[];
      readonly file?: never;
    } & ({ readonly mode: "check" } | { readonly mode: "discover" }))
);

/** Linters inspect the checkout on disk. They own their inventory and run once per CLI check. */
export interface Linter {
  /** Unique prefix for linter diagnostics, for example `oxlint`. */
  readonly name: string;
  /** Project guidance, available before running the linter or scanning files. */
  readonly guidance?: readonly Guidance[];
  /** Whether this adapter checks the native file selection for inline lint configuration. */
  readonly supportsStrict?: boolean;
  /** Resolve plugins in a trusted checkout. Return undefined for a file outside this host in rules mode. */
  readonly prepare?: (input: PrepareInput) => Linter | undefined;
  /** Shared source index requested by the registered plugins in a prepared checkout. */
  readonly sources?: SourceOptions;
  /** Run once in the trusted checkout. An empty scope requests a full native lint pass. */
  readonly run: (input: {
    root: string;
    scope: readonly string[];
    snapshot?: SharedProject;
    /** Inherits the prepared policy. Direct calls without a policy use the native configuration. */
    strict?: boolean;
  }) => LinterReport;
}

type SourceRequest = { readonly name: string; readonly sources?: SourceOptions };

// An empty declaration opts in to the checkout's selection. Do not silently
// narrow a different plugin's default scope to another package's constraints.
export function sharedSources(
  checkout: SourceOptions | undefined,
  requests: readonly SourceRequest[],
) {
  let first = checkout && { name: "checkout", sources: checkout };
  let requested = false;

  for (const { name, sources } of requests) {
    if (!sources) continue;

    requested = true;
    const options = Object.keys(sources).length ? sources : (checkout ?? {});

    if (first && !isDeepStrictEqual(options, first.sources))
      throw new Error(
        `Use the same sources for a shared index. ${first.name} requests ${JSON.stringify(first.sources)}, ${name} requests ${JSON.stringify(options)}. Set sources in defineBretelles or provide a custom project loader.`,
      );

    first ??= { name, sources: options };
  }

  return requested ? first?.sources : undefined;
}

/** Only enable strict checks on files with a known reader. */
export function checksDirectives(file: string, formats?: readonly Format[]) {
  return /\.[cm]?[jt]sx?$/i.test(file) || !!formatFor(file, formats);
}

export const noInlineConfig = {
  name: "bretelles/no-inline-config",
  guideline:
    "Remove the inline lint directive. Scope the setting to this path with `files` in ESLint or `overrides` in Oxlint.",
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
