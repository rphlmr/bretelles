import { z } from "zod";
import {
  DirectoriesSchema,
  SegmentSchema,
  SourceFileSchema,
  type ImportSelector,
} from "../definitions/contract.ts";
import type { PortableModule } from "../definitions/portable.public.ts";
import { defineRules } from "../definitions/rules.public.ts";
import { files } from "../definitions/selectors.public.ts";
import { isSynchronous, parseDefinition } from "../engine/config/validation.public.ts";
import { definePreset } from "../plugins.ts";

export interface OperationRegistryOptions {
  /** Feature roots where the operation binding is used. */
  readonly under: string | readonly string[];
  /** Match the binding module by specifier, resolved path, or a selector such as moduleRef. */
  readonly target: string | ImportSelector;
  /** Original exported names of the operation binding, even when imported under an alias. */
  readonly members: readonly string[];
  /** Match protected names on any runtime statement, including inline type specifiers. */
  readonly includeInlineTypes?: boolean;
  /** Exact registry source file including its extension. */
  readonly registry: string;
  /** Require a standalone top-level load of each declaration in the registry. */
  readonly registryImport?: "side-effect";
  /** Required declaration filename suffix, defaulting to operations.public.ts. */
  readonly declaration?: string;
  /** Skip only the registration check while this optional registry does not exist. */
  readonly when?: "registry-exists";
}

const RegistrySchema = z.strictObject({
  under: DirectoriesSchema,
  target: z.union([z.string().min(1), z.custom<ImportSelector>(isSynchronous)]),
  members: z.array(z.string().min(1)).min(1).readonly(),
  includeInlineTypes: z.boolean().exactOptional(),
  registry: SourceFileSchema,
  registryImport: z.literal("side-effect").exactOptional(),
  declaration: SegmentSchema.pipe(SourceFileSchema).default("operations.public.ts"),
  when: z.literal("registry-exists").exactOptional(),
});

/**
 * Require a direct runtime import in the registry for each file importing an operation
 * binding at runtime. Check the declaration's location independently of registration.
 */
export function operationRegistry(options: OperationRegistryOptions) {
  const {
    under,
    declaration,
    target,
    members,
    registry,
    registryImport,
    when,
    includeInlineTypes,
  } = parseDefinition(RegistrySchema, options);
  const binding = { target, members, ...(includeInlineTypes && { includeInlineTypes }) };
  return definePreset({
    rules: [
      defineRules({
        "operations/declaration": {
          kind: "forbid-import",
          from: files({ under, except: [{ endsWith: declaration }] }),
          ...binding,
          phase: "runtime",
          message: `Declare feature operations in a file ending in ${declaration}.`,
        },
        "operations/registration": {
          kind: "require-registration",
          from: files({ under }),
          ...binding,
          registry,
          ...(registryImport && { registryImport }),
          ...(when && { when }),
          message:
            registryImport === "side-effect"
              ? `Load the operation declaration with a top-level side-effect import in ${registry}.`
              : `Load the operation declaration with a runtime import in ${registry}.`,
        },
      }),
    ],
  });
}

/**
 * Check direct imports against the files and exact external dependencies of definePortableModule.
 * Pass the same module to testConsumer to compile and run a consumer in isolation.
 */
export function portableModule(module: PortableModule) {
  if (!module?.imports?.from || !module.imports.target) {
    throw new Error("Pass the module returned by definePortableModule to portableModule.");
  }
  return definePreset({
    rules: [
      defineRules("forbid-import", {
        "module/portable": {
          ...module.imports,
          message:
            "Use only the portable module's own files and declared dependencies, including types.",
        },
      }),
    ],
  });
}
