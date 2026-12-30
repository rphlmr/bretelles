import type { Location } from "./engine/model/contract.public.ts";

/** An attributed diagnostic with project guidance when configured. */
export interface Finding {
  /** Native rule identifier, or the strict-mode convention for an inline lint directive. */
  readonly rule: string;
  /** Source and one-based coordinates. */
  readonly at: Location;
  /** Describe the observed problem here, for example which module introduced an import. */
  readonly message: string;
  /** Adds a case-specific instruction after the rule guideline. */
  readonly guideline?: string;
  /** A non-blocking diagnostic that still appears in JSON and detailed output. */
  readonly review?: boolean;
}
