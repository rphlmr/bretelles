import * as z from "zod";
import { isSource } from "../engine/ownership/contract.public.ts";

/** Standalone CLI entry points reserved at the root of an automatic inventory. */
export const standaloneConfigs: readonly string[] = ["bretelles.config.ts", "bretelles.config.mts"];

/** Literal paths retain brackets and other route syntax. No glob expansion takes place. */
export const ProjectPathSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      value === value.trim() &&
      !/^[A-Za-z]:|[\\*?\0\r\n]/.test(value) &&
      value.split("/").every((part) => part && part !== "." && part !== ".."),
    "Use a literal project-relative path with forward slashes.",
  );

export const SourceFileSchema = ProjectPathSchema.refine(
  isSource,
  "Include the exact source file extension.",
);

export const SegmentSchema = ProjectPathSchema.refine(
  (value) => !value.includes("/"),
  "Use a single path segment.",
);

export const DirectoriesSchema = z.union([
  ProjectPathSchema,
  z.array(ProjectPathSchema).min(1).readonly(),
]);
export const FileListSchema = z.array(SourceFileSchema).min(1).readonly();
/** Bare local package names used when constructing an isolated consumer. */
export const PackageNameSchema = z
  .string()
  .regex(
    /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i,
    "Use a package name without a subpath.",
  )
  .refine(
    (value) => !value.toLowerCase().split("/").includes("node_modules"),
    "Use a package name.",
  );
