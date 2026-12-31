import { sourceCheck } from "./plugins.ts";
export function explicitMembers(markers: readonly string[]) {
  return sourceCheck({ explicitMembers: markers });
}
