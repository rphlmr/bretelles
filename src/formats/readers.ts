import type { ComponentRegion } from "./positions.public.ts";
import type { Reader } from "./document.ts";
import { readVue } from "./vue.ts";
import { readSvelte } from "./svelte.ts";
import { readAstro } from "./astro.ts";

// Both configuration validation and document dispatch use this private list.
export const readers: Readonly<Record<ComponentRegion["format"], Reader>> = {
  vue: readVue,
  svelte: readSvelte,
  astro: readAstro,
};
