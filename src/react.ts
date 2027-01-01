import type { Source } from "./engine/model/contract.ts";
import { defineRules } from "./definitions/rules.public.ts";
import { anyFile } from "./definitions/selectors.public.ts";
import { sourceCheck } from "./plugins.ts";

interface Scope {
  readonly from?: (file: Source) => boolean;
}

/** Report JSX syntax even with automatic runtime transforms. No UI package import is required. */
export function noJsx({ from = anyFile }: Scope = {}) {
  return sourceCheck({ noJsx: from });
}

/** Check local state feedback independently of any restrictions on React imports. */
export function effectCycles({ from = anyFile }: Scope = {}) {
  return sourceCheck({ effectCycles: from });
}

/** Reserve runtime effect imports and opaque React bindings for approved adapters. */
export function noProductEffects({ from = anyFile }: Scope = {}) {
  return defineRules("forbid-import", {
    "react/no-product-effects": {
      from,
      target: "react",
      phase: "runtime",
      members: ["useEffect", "useLayoutEffect", "useInsertionEffect", "default"],
      message:
        "Keep useEffect out of product code. Use named React imports and choose an event handler, loader, selector or reviewed adapter.",
    },
  });
}
