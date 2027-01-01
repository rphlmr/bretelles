import { z } from "zod";

import type { Architecture } from "../engine/config/contract.ts";
import type { RootDefinitions } from "./ownership.public.ts";
import {
  handleInvalidPromise,
  isSynchronous,
  parseDefinition,
} from "../engine/config/validation.public.ts";
import { isEntry, isPublicModule } from "../engine/ownership/contract.ts";
import {
  ProjectPathSchema,
  assertRecord,
  implementationFiles,
  underDirectory,
} from "./contract.ts";
import { prepareOwnership } from "./ownership.public.ts";

const PathsSchema = z.array(ProjectPathSchema).min(1).readonly();
const ExtensionSchema = z.strictObject({
  extend: z.union(
    [
      z.strictObject({ featuresIn: PathsSchema, wireServicesIn: PathsSchema.exactOptional() }),
      z.strictObject({ featuresIn: PathsSchema.exactOptional(), wireServicesIn: PathsSchema }),
    ],
    {
      error:
        "Add at least one non-empty list of literal directories in featuresIn or wireServicesIn.",
    },
  ),
});

const LayoutSchema = z.strictObject({
  rootWorkspace: z.enum(["package", "container"]),
  production: z.union([z.literal("all"), PathsSchema], {
    error: 'Choose "all" or a non-empty list of production directories.',
  }),
  testFiles: z
    .custom<(file: string) => boolean>(isSynchronous, "Use a synchronous test selector.")
    .exactOptional(),
  publicEntries: z.union(
    [
      z.enum(["standard", "public-only"]),
      z.custom<(file: string) => boolean>(
        isSynchronous,
        "Use a synchronous public entry selector.",
      ),
    ],
    { error: 'Choose "standard", "public-only" or a synchronous file selector.' },
  ),
  ownership: z.custom<RootDefinitions>(
    Array.isArray,
    "Declare ownership roots with by: feature, folder or layer.",
  ),
  composition: z.array(ProjectPathSchema).readonly(),
});

interface CustomLayout extends z.input<typeof LayoutSchema> {
  readonly extend?: never;
}

type Extension = z.input<typeof ExtensionSchema> & {
  readonly [K in keyof z.input<typeof LayoutSchema>]?: never;
};
export type Layout = CustomLayout | Extension;

interface Plan {
  readonly conventions: Pick<
    Architecture,
    "featuresIn" | "rootWorkspace" | "wireServicesIn" | "isPublicFile" | "isTool" | "isTestFile"
  >;
  readonly bind?: ReturnType<typeof prepareOwnership>["bind"];
}

function entrySelector(entries: CustomLayout["publicEntries"], publicOnly: boolean) {
  if (entries === "public-only") return isPublicModule;
  if (typeof entries === "function") {
    return publicOnly ? (file: string) => isPublicModule(file) && entries(file) : entries;
  }
  if (publicOnly) {
    throw new Error(
      'A preset requires layout.publicEntries: "public-only" or a narrower selector.',
    );
  }
  return isEntry;
}

/** A custom layout replaces all inferred roots. Adding to the starter is a separate, explicit choice. */
export function prepareLayout(
  layout: Layout | undefined,
  { publicOnly, featuresIn: roots }: { publicOnly: boolean; featuresIn: readonly string[] },
): Plan {
  const starter = {
    ...(publicOnly && { isPublicFile: isPublicModule }),
    ...(roots.length && { featuresIn: roots }),
  };
  if (layout === undefined) {
    return { conventions: starter };
  }

  assertRecord(layout, "layout");

  if ("extend" in layout) {
    const { extend } = parseDefinition(ExtensionSchema, layout);
    return {
      conventions: {
        ...starter,
        ...extend,
        ...(extend.featuresIn && { featuresIn: [...roots, ...extend.featuresIn] }),
      },
    };
  }

  const { rootWorkspace, production, publicEntries, testFiles, ownership, composition } =
    parseDefinition(LayoutSchema, layout);
  const { featuresIn, bind } = prepareOwnership(ownership);
  const inside = production === "all" ? null : underDirectory(production);

  return {
    conventions: {
      rootWorkspace,
      featuresIn,
      isPublicFile: entrySelector(publicEntries, publicOnly),
      ...(testFiles && { isTestFile: testFiles }),
      wireServicesIn: { only: composition },
      ...(inside ? { isTool: (file: string) => !inside(file) } : {}),
    },
    bind,
  };
}

/** Each scan owns its classification cache, even when a project is inspected repeatedly. */
export function createLayoutScan({ conventions, bind }: Plan) {
  // Resolve the test convention once per source for ownership and the graph.
  const tests = new Map<string, boolean>();
  const classify = conventions.isTestFile;
  const isTest =
    classify &&
    ((file: string) => {
      const known = tests.get(file);
      if (known !== undefined) return known;
      const result = classify(file);
      if (typeof result !== "boolean") {
        handleInvalidPromise(result);
        throw new Error("testFiles must return a boolean.");
      }
      tests.set(file, result);
      return result;
    });

  return {
    conventions: { ...conventions, ...(isTest && { isTestFile: isTest }) },
    bindInventory: (files: readonly string[]) => {
      const implementations = implementationFiles(files, isTest);
      return { implementations, ownership: bind?.(implementations) };
    },
  };
}
