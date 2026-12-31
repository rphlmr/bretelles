import type { Source } from "./engine/model/contract.ts";
import { defineRules } from "./definitions/rules.public.ts";
import { anyFile } from "./definitions/selectors.public.ts";

export function noProductEffects({
  from = anyFile,
}: { readonly from?: (file: Source) => boolean } = {}) {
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
