import * as z from "zod";

import { parseDefinition } from "../engine/config/validation.public.ts";
import { FileListSchema, PackageNameSchema } from "./contract.public.ts";

const ModuleSchema = z.strictObject({
  files: FileListSchema,
  dependencies: z.array(PackageNameSchema).default([]).readonly(),
});

interface ModuleInput {
  /** Exact project-relative paths copied into the isolated consumer. */
  readonly files: readonly string[];
  /** Installed packages to link by bare name. Defaults to none. */
  readonly dependencies?: readonly string[];
}

/** Define a closed set of sources and dependencies for a consumer check. */
export function definePortableModule(input: ModuleInput) {
  const { files: sources, dependencies } = parseDefinition(ModuleSchema, input);

  return Object.freeze({
    files: sources,
    dependencies,
  });
}

/** Files and declared dependencies copied into an isolated consumer. */
export type PortableModule = ReturnType<typeof definePortableModule>;
