import { z } from "zod";
import { DirectoriesSchema, ProjectPathSchema } from "../definitions/contract.ts";
import { defineRules } from "../definitions/rules.public.ts";
import { files, imports } from "../definitions/selectors.public.ts";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { definePreset } from "../plugins.ts";

export type HostScope = {
  /** One or more roots disjoint from all other configured scopes. */
  readonly under: string | readonly string[];
} & (
  | {
      /** Reserve these packages or scopes, including subpaths, for this host. */
      readonly packages?: readonly string[];
      readonly shared?: never;
    }
  | {
      /** Allow every configured host to consume this scope. Shared code cannot import a host. */
      readonly shared: true;
      readonly packages?: never;
    }
);

const HostSchema = z
  .strictObject({
    under: DirectoriesSchema,
    packages: z.array(ProjectPathSchema).min(1).readonly().exactOptional(),
    shared: z.literal(true).exactOptional(),
  })
  .refine((host) => !host.shared || !host.packages, "Only a host can reserve packages.");

const HostsSchema = z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), HostSchema);

/**
 * Isolate named hosts by resolved path and reserved packages, including type imports.
 * Only the declared scopes participate. Each host name becomes a hosts/<name> diagnostic.
 */
export function hosts(options: Readonly<Record<string, HostScope>>) {
  const scopes = Object.entries(parseDefinition(HostsSchema, options));
  if (scopes.length < 2 || scopes.every(([, host]) => host.shared)) {
    throw new Error("Declare at least one host and a separate caller or peer host.");
  }
  const roots = scopes.flatMap(([, host]) => host.under);
  for (const [index, root] of roots.entries()) {
    if (roots.some((other, i) => index !== i && (root === other || root.startsWith(`${other}/`)))) {
      throw new Error(`Overlapping host roots at "${root}". Use separate directories.`);
    }
  }

  const rules = scopes.flatMap(([name, host]) => {
    if (host.shared) return [];
    return [
      defineRules("forbid-import", {
        [`hosts/${name}`]: {
          from: files({ under: roots, except: [{ under: host.under }] }),
          target: imports({
            anyOf: [
              { targetPath: { under: host.under } },
              ...(host.packages ? [{ packages: host.packages }] : []),
            ],
          }),
          message: `Keep ${name} dependencies in their host. Share operations through an independent API.`,
        },
      }),
    ];
  });
  return definePreset({ rules });
}
