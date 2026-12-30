import { createRequire } from "node:module";
import type * as Astro from "@astrojs/compiler-rs";
import type * as Vue from "@vue/compiler-dom";
import type { Span } from "./positions.public.ts";

// Svelte's public ESTree Program type omits the offsets returned by the modern parser.
interface SvelteScript {
  content: Span;
  attributes: { name: string; value: true | { type: string; data: string }[] }[];
}

interface Compilers {
  "@astrojs/compiler-rs": typeof Astro;
  "@vue/compiler-dom": typeof Vue;
  "svelte/compiler": {
    parse: (
      text: string,
      options: { modern: true },
    ) => {
      module: SvelteScript | null;
      instance: SvelteScript | null;
      fragment: unknown;
      options: { attributes: unknown } | null;
      comments: unknown;
    };
  };
}

// Resolution starts at the installed package, never at an external --root.
const load = createRequire(import.meta.url);

export function peer<Name extends keyof Compilers>(name: Name): Compilers[Name] {
  try {
    return load(name);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const dependency = name === "svelte/compiler" ? "svelte" : name;

    throw new Error(
      `Install ${dependency} to read this component. Could not load ${name}. ${reason}`,
      { cause },
    );
  }
}
