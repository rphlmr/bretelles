import { definePreset } from "./plugins.ts";
import { noProductEffects } from "./react.ts";
export function react(options?: Parameters<typeof noProductEffects>[0]) {
  return definePreset({ rules: [noProductEffects(options)] });
}
