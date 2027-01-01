import type { ScopeStatus } from "../adoption/contract.ts";
import type { ImportContext, Source } from "../engine/model/contract.ts";
import type { FileSelector, ImportSelector } from "./contract.ts";

interface SelectorInfo {
  readonly criteria: object;
  readonly preview?: (source: Source, rejected?: boolean) => ScopeStatus;
  readonly only?: readonly string[];
  readonly targetFiles?: readonly string[];
  readonly marked?: true;
  readonly resolvedPackages?: true;
  readonly observe?: (context: ImportContext, excepted: () => void) => boolean;
}

// Keep selector functions callable and their validated inputs private to the definition.
const selectors = new WeakMap<object, SelectorInfo>();

export function describeSelector<T extends FileSelector | ImportSelector>(
  selector: T,
  info: SelectorInfo,
): T {
  selectors.set(selector, info);
  return selector;
}

export function selectorInfo(selector: FileSelector | ImportSelector) {
  return selectors.get(selector);
}

export function describeFile(selector: FileSelector, info: SelectorInfo) {
  return describeSelector(selector, {
    preview: (source) => (selector(source) ? "eligible" : "outside"),
    ...info,
  });
}

/** Only registered, declarative selectors can be asked about a source with no traffic. */
export function previewFile({
  selector,
  source,
  rejected = false,
}: {
  selector: FileSelector;
  source: Source;
  rejected?: boolean;
}): ScopeStatus {
  return selectors.get(selector)?.preview?.(source, rejected) ?? "unknown";
}

/** Detach validated data. Never print function bodies, or call a predicate to describe it. */
export function describeCriteria(criteria: object): Record<string, unknown> {
  function describe(value: unknown): unknown {
    if (typeof value === "function") {
      const info = selectors.get(value);
      return info ? describeCriteria(info.criteria) : { custom: true };
    }
    if (Array.isArray(value)) return value.map(describe);
    if (value && typeof value === "object") return describeCriteria(value);
    return value;
  }
  return Object.fromEntries(
    Object.entries(criteria).map(([name, value]) => [name, describe(value)]),
  );
}
