import { extname } from "node:path";
import * as z from "zod";
import type { ComponentRegion } from "./positions.public.ts";
import { readers } from "./readers.ts";

const name = z.custom<ComponentRegion["format"]>(
  (value) => typeof value === "string" && Object.hasOwn(readers, value),
  "Choose a supported format from bretelles/formats.",
);
const descriptor = z.strictObject({ name }).readonly();

/** A serializable format selection. Use the builders from bretelles/formats. */
export type Format = z.output<typeof descriptor>;

/** Read Vue single-file components using @vue/compiler-dom. */
export function vue() {
  return Object.freeze({ name: "vue" } as const);
}

/** Read Svelte components using svelte/compiler. */
export function svelte() {
  return Object.freeze({ name: "svelte" } as const);
}

/** Read Astro components using @astrojs/compiler-rs. */
export function astro() {
  return Object.freeze({ name: "astro" } as const);
}

export const formatList = z
  .array(descriptor)
  .refine(
    (formats) => new Set(formats.map((format) => format.name)).size === formats.length,
    "Choose each component format only once.",
  )
  .prefault([])
  .readonly();

export function formatFor(file: string, formats?: readonly Format[]) {
  if (!formats?.length) return;

  const extension = extname(file).slice(1);

  return formats.find((format) => format.name === extension)?.name;
}
