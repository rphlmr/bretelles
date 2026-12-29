import * as z from "zod";
import {
  handleInvalidPromise,
  isSynchronous,
  parseDefinition,
} from "../engine/config/validation.public.ts";
import { parent } from "../engine/ownership/contract.public.ts";
import type { IndexedProject } from "../plugin/modules.public.ts";
import { perProject } from "../project.ts";
import { files, paths, type Patterns } from "./patterns.ts";

type Owner = (file: string, project: IndexedProject) => string | undefined;

/** The nearest matching parent folder, or a project-specific owner. Return undefined for files outside a group. */
export type GroupBy = Patterns | Owner;

export const grouping = z.union([
  paths,
  z.custom<Owner>(isSynchronous, "Expected a synchronous groupBy."),
]);

/** Use the same boundaries for cycles, import restrictions and public entries. */
export function groups(input: GroupBy) {
  const value = parseDefinition(grouping, input);
  const owner = typeof value === "function" ? value : folderOwner(files(value));

  return perProject((project: IndexedProject) => {
    const cache = new Map<string, string | undefined>();
    return (file: string) => {
      if (cache.has(file)) return cache.get(file);

      const group = owner(file, project);

      if (group !== undefined && (typeof group !== "string" || !group.trim())) {
        handleInvalidPromise(group);
        throw new TypeError("Return an owner name or undefined from groupBy.");
      }

      cache.set(file, group);

      return group;
    };
  });
}

function folderOwner(matches: (folder: string) => boolean) {
  return (file: string) => {
    for (let dir = parent(file); dir; dir = parent(dir)) {
      if (matches(dir)) return dir;
    }

    return undefined;
  };
}
