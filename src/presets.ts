import { z } from "zod";
import { explicitMembers } from "./contracts.ts";
import {
  DirectoriesSchema,
  FileSelectorSchema,
  type FileSelector,
} from "./definitions/contract.ts";
import { defineRules } from "./definitions/rules.public.ts";
import { files, imports } from "./definitions/selectors.public.ts";
import { isSynchronous, parseDefinition } from "./engine/config/validation.public.ts";
import { kebabCasePaths } from "./paths.ts";
import { definePreset } from "./plugins.ts";
import { effectCycles, noJsx, noProductEffects } from "./react.ts";
import { maxParameters, namedOptions } from "./signatures.ts";

export { electronIpc, type ElectronIpcOptions } from "./presets/electron.public.ts";
export { hosts, type HostScope } from "./presets/hosts.public.ts";
export { layers, type LayersOptions } from "./presets/layers.public.ts";
export {
  operationRegistry,
  portableModule,
  type OperationRegistryOptions,
} from "./presets/operations.public.ts";
export { workflows, type WorkflowsOptions } from "./presets/workflows.public.ts";

export interface HeadlessFeaturesOptions {
  /** Headless roots, defaulting to src/features. These also extend starter ownership. */
  readonly under?: string | readonly string[];
  /** Object markers that require explicit lower camel case members. Defaults to ["contractGroup"]. */
  readonly contractGroups?: readonly string[];
  /** Send externally imposed interface signatures to review instead of blocking them. */
  readonly reviewInterface?: NonNullable<Parameters<typeof maxParameters>[0]["reviewInterface"]>;
}

const HeadlessFeaturesSchema = z.strictObject({
  under: DirectoriesSchema.default("src/features"),
  contractGroups: z.array(z.string().min(1)).min(1).readonly().default(["contractGroup"]),
  reviewInterface: z
    .custom<NonNullable<HeadlessFeaturesOptions["reviewInterface"]>>(
      isSynchronous,
      "Use a synchronous interface selector.",
    )
    .exactOptional(),
});

/**
 * Forbid JSX and direct React, React DOM, XState React bindings and Electron imports, including types, under the selected roots.
 * Workspace exports into those roots must resolve to public entries. Other package exports stay independent.
 * The whole project uses named *.public entries, no public type renames, strict kebab-case paths,
 * explicit contract groups and named options for 3+ parameters or optional TypeScript inputs.
 * A complete layout keeps its own ownership roots and may narrow the public entry selector.
 * Use hosts() to isolate local host files and react() to check effects in the renderer.
 */
export function headlessFeatures(options: HeadlessFeaturesOptions = {}) {
  const { under, contractGroups, reviewInterface } = parseDefinition(
    HeadlessFeaturesSchema,
    options,
  );
  const from = files({ under });
  return definePreset({
    featuresIn: under,
    publicEntries: "public-only",
    publicTypeAliases: "forbid",
    rules: [
      maxParameters({ max: 2, ...(reviewInterface && { reviewInterface }) }),
      namedOptions(),
      kebabCasePaths("strict"),
      explicitMembers(contractGroups),
      noJsx({ from }),
      defineRules("forbid-import", {
        "headless/dependencies": {
          from,
          target: imports({
            packages: ["react", "react-dom", "electron", "@xstate/react", "@xstate/store-react"],
          }),
          message: "Move UI bindings to the host. Expose a headless operation to its callers.",
        },
        "headless/private-exports": {
          target: imports({ resolution: "package_export", to: files({ under, role: "internal" }) }),
          message:
            "Point the workspace export at a *.public entry. Keep feature internals private.",
        },
      }),
    ],
  });
}

export type ReactOptions = {
  /** Check feedback in all files by default, including adapters. */
  readonly detectCycles?: boolean | FileSelector;
} & (
  | { readonly effects: "allow"; readonly from?: never }
  | {
      /** Reserve effect imports for adapters. By default the preset only checks feedback. */
      readonly effects?: "forbid";
      /** Restrict imports in these files. Supplying from alone opts into the ban. */
      readonly from?: FileSelector;
    }
);

const ReactSchema = z.strictObject({
  effects: z.enum(["allow", "forbid"]).exactOptional(),
  from: FileSelectorSchema.exactOptional(),
  detectCycles: z.union([z.boolean(), FileSelectorSchema]).exactOptional(),
});

/** Detect state feedback in React effects. The separate import restriction is opt-in. */
export function react(options: ReactOptions = {}) {
  const { effects, from, detectCycles = true } = parseDefinition(ReactSchema, options);
  if (from && effects === "allow") {
    throw new Error(
      "Use from to restrict effect imports or detectCycles to scope cycle detection.",
    );
  }
  const rules = [];
  if (effects === "forbid" || from) rules.push(noProductEffects(from ? { from } : {}));
  if (detectCycles) rules.push(effectCycles(detectCycles === true ? {} : { from: detectCycles }));
  return definePreset({ rules });
}
