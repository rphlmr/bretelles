import type { Rules } from "./engine/rules/contract.ts";
import { sourceCheck } from "./plugins.ts";

export function maxParameters({
  max,
  reviewInterface,
}: {
  readonly max: number;
  readonly reviewInterface?: NonNullable<Rules["reviewInterface"]>;
}) {
  if (!Number.isSafeInteger(max) || max < 0)
    throw new RangeError("Expected a non-negative parameter limit.");
  return sourceCheck({ maxParameters: max, ...(reviewInterface && { reviewInterface }) });
}

/** Require optional TypeScript inputs to be passed inside a named options object. */
export function namedOptions() {
  return sourceCheck({ namedOptions: true });
}
