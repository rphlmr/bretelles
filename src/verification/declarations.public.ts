import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import {
  DirectoriesSchema,
  FileListSchema,
  PackageNameSchema,
  SegmentSchema,
  SourceFileSchema,
} from "../definitions/contract.ts";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { readDeclarations } from "../engine/project/declarations.public.ts";
import { localFile, RootSchema } from "./fixtures.ts";

const EntrySchema = z.strictObject({
  under: DirectoriesSchema,
  marker: SegmentSchema.pipe(SourceFileSchema),
});
const OptionsSchema = z.strictObject({
  root: RootSchema,
  entries: z.union([FileListSchema, EntrySchema]),
  allowPackages: z.array(PackageNameSchema).readonly().default([]),
  // When supplied, only these additional sources may occur in the emitted declarations.
  allowFiles: z.array(SourceFileSchema).readonly().exactOptional(),
});

type Options = z.input<typeof OptionsSchema>;

function discover(root: string, group: z.output<typeof EntrySchema>) {
  const entries: string[] = [];

  function search(folder: string) {
    for (const item of readdirSync(join(root, folder), { withFileTypes: true })) {
      const file = `${folder}/${item.name}`;

      if (item.isDirectory() && item.name !== "node_modules" && item.name !== ".git") {
        search(file);
      } else if (item.isFile() && item.name === group.marker) {
        entries.push(file);
      }
    }
  }

  for (const folder of typeof group.under === "string" ? [group.under] : group.under) {
    localFile(root, folder);
    search(folder);
  }

  if (!entries.length) {
    throw new Error(`No declaration entries matched ${group.marker}.`);
  }

  return [...new Set(entries)].toSorted();
}

export interface DeclarationLeak {
  readonly entry: string;
  readonly route: readonly string[];
  readonly specifier: string;
  /** Resolved project file for a local declaration outside allowFiles. */
  readonly target?: string;
}

/** Follow only declarations reachable from the selected entries. Return one route per leaking site. */
export function inspectDeclarations(input: Options): DeclarationLeak[] {
  const options = parseDefinition(OptionsSchema, input);
  const root = realpathSync(options.root);
  const entries = "marker" in options.entries ? discover(root, options.entries) : options.entries;
  const allowed = options.allowFiles && new Set([...entries, ...options.allowFiles]);

  for (const file of entries) {
    localFile(root, file);
  }

  const { graph, checkPublished } = readDeclarations(root, entries);
  for (const file of graph.keys()) {
    localFile(root, file);
  }
  const leaks: DeclarationLeak[] = [];

  for (const entry of entries) {
    const paths = new Map<string, string[]>([[entry, [entry]]]);

    for (const [file, route] of paths) {
      const edges = graph.get(file);

      if (!edges) {
        throw new Error(`No declaration was emitted for ${file}.`);
      }

      for (const [specifier, target] of edges) {
        if (target) {
          if (allowed && !allowed.has(target)) leaks.push({ entry, route, specifier, target });
          if (!paths.has(target)) {
            paths.set(target, [...route, target]);
          }
        } else if (
          !options.allowPackages.some(
            (name) => specifier === name || specifier.startsWith(`${name}/`),
          )
        ) {
          leaks.push({ entry, route, specifier });
        }
      }
    }
  }

  // Keep the actionable import route when the declaration is already known to leak.
  if (allowed && leaks.length === 0) checkPublished(options.allowPackages.length > 0);
  return leaks;
}

/** Register a portability test. The normal source scan never emits declarations. */
export function testDeclarations(options: Options) {
  void test("public declarations expose only approved dependencies", () => {
    const leaks = inspectDeclarations(options);

    if (leaks.length) {
      throw new Error(
        leaks
          .map(({ route, specifier, target }) => [...route, target ?? specifier].join(" → "))
          .join("\n"),
      );
    }
  });
}
