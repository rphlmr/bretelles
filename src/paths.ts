import { sourceCheck } from "./plugins.ts";
import type { Source } from "./engine/model/contract.ts";
export function kebabCasePaths(mode: "strict" | true | ((source: Source) => boolean) = true) {
  return sourceCheck({ kebabCase: mode });
}
