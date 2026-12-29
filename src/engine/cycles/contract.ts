import type { Dependency, Phase } from "../model/contract.public.ts";

/** Each projected edge retains the original statement for actionable cycle reports. */
export interface Arc {
  /** Importing file or group key. */
  readonly start: string;
  /** Imported file or group key. */
  readonly end: string;
  /** Type-only when any link of the traced dependency requires a type-only selection. */
  readonly phase: Phase;
  /** Original statement at the importing site, suitable for a diagnostic location. */
  readonly dependency: Dependency;
  /** Resolved provider file after any forwarding, even when `end` is a group key. */
  readonly origin: string;
  /** Unowned modules traversed to reach the provider, if any. */
  readonly via?: readonly string[];
}

/** A maximal mutually reachable set and its internal edges. */
export interface Loop {
  readonly phase: Phase;
  readonly members: ReadonlySet<string>;
  readonly internal: readonly Arc[];
}
