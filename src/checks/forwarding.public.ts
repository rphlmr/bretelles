import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import type { PublicAlias } from "../engine/model/contract.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { fileScope, selector, type FileSelector } from "./patterns.ts";

/** Restrict forwarding while allowing an entry point to implement or compose its own API. */
export interface ForwardingRestriction {
  /** Files that own their exports. */
  readonly from: FileSelector;
  /** Permit a local type alias of an imported type. Explicit re-exports still fail. */
  readonly allowTypeAliases?: boolean;
  /** Require locally declared names to be exported at their declaration instead of a separate export list. */
  readonly requireInline?: boolean;
}

const restriction = z.strictObject({
  from: selector,
  allowTypeAliases: z.boolean().optional(),
  requireInline: z.boolean().optional(),
});

/**
 * Reject re-exports and exported aliases of imported bindings in the selected files.
 * @example noForwarding({from: publicFiles, allowTypeAliases:true})
 */
export function noForwardingCheck(options: ForwardingRestriction) {
  const parsed = parseDefinition(restriction, options);
  const included = fileScope(parsed);

  return ({ file, kind }: PublicAlias, project: PluginProject) => {
    if (!included(file, project) || (kind === "type" && parsed.allowTypeAliases)) return;

    if (kind === "list")
      return parsed.requireInline ? "Export each local name at its declaration." : undefined;

    if (kind === "type") return "This alias forwards an imported type.";

    if (kind === "value") return "This alias forwards an imported value.";

    return "This public entry point forwards an export.";
  };
}
