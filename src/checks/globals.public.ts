import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import type { GlobalAccess } from "../engine/model/contract.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { fileScope, selector, text, type FileSelector } from "./patterns.ts";

/** Exact names of host effects forbidden in a group of files. */
export interface GlobalRestriction {
  /** Match bare names and static dotted paths such as navigator.sendBeacon. */
  readonly names: readonly string[];
  /** Limit the rule to selected callers, e.g. files belonging to a portable workflow. */
  readonly from?: FileSelector;
  /** Files allowed to access the host, e.g. the platform adapter. */
  readonly except?: FileSelector;
}

const restriction = z.strictObject({
  names: z
    .array(text.refine((name) => name.split(".").every(Boolean), "Expected a dotted name."))
    .min(1),
  from: selector.optional(),
  except: selector.optional(),
});

/**
 * Forbid reads and bindings, including aliases and static destructuring. The standard
 * JS hosts globalThis, global, window and self can qualify a name. Locals, declarations
 * and erased references are ignored. Use onEach("globals", ...) for custom host shapes.
 * @example noGlobals({from:"src/core/**", names:["fetch", "navigator.sendBeacon"]})
 */
export function noGlobalsCheck(options: GlobalRestriction) {
  const parsed = parseDefinition(restriction, options);
  const names = new Set(parsed.names);
  const included = fileScope(parsed);

  return ({ file, kind, path }: GlobalAccess, project: PluginProject) => {
    if (kind === "declaration" || path.some((part) => part.includes("."))) return;

    const full = path.join(".");
    // Support both explicit paths and their conventional host-qualified spellings.
    const name = names.has(full)
      ? full
      : full.replace(/^(?:(?:globalThis|global|window|self)\.)+/, "");

    if (names.has(name) && included(file, project)) return `Uses global ${name}.`;

    return undefined;
  };
}
