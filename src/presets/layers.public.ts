import { z } from "zod";
import { ProjectPathSchema, SegmentSchema } from "../definitions/contract.ts";
import { defineRules } from "../definitions/rules.public.ts";
import { files, imports } from "../definitions/selectors.public.ts";
import { parseDefinition } from "../engine/config/validation.public.ts";
import type { Source } from "../engine/model/contract.ts";
import { definePreset } from "../plugins.ts";

export interface LayersOptions {
  /** Domain layer name, defaulting to "domain". */
  readonly domain?: string;
  /** Application layer name, defaulting to "application". */
  readonly application?: string;
  /** Private adapter layer name, defaulting to "adapters". */
  readonly adapters?: string;
  /** Enable shared infrastructure checks for this additional layer name. */
  readonly infrastructure?: string;
  /** Technical packages or scopes, including subpaths, reserved for code outside domain and application. */
  readonly packages?: readonly string[];
}

const LayersSchema = z
  .strictObject({
    domain: SegmentSchema.default("domain"),
    application: SegmentSchema.default("application"),
    adapters: SegmentSchema.default("adapters"),
    infrastructure: SegmentSchema.exactOptional(),
    packages: z.array(ProjectPathSchema).min(1).readonly().exactOptional(),
  })
  .refine(({ domain, application, adapters, infrastructure }) => {
    const names = [domain, application, adapters, infrastructure];
    return new Set(names).size === names.length;
  }, "Use distinct names for the ownership layers.");

const composition = (source: Source) => source.composition !== null;

/**
 * Require matching by: "layer" roots in layout.ownership. The domain cannot import
 * application code or Node builtins. Neither layer may import adapters, composition,
 * selected infrastructure or listed packages. Wire private adapters with allowWiring
 * in their own workspace. Other workspaces must call a public operation.
 */
export function layers(options: LayersOptions = {}) {
  const names = parseDefinition(LayersSchema, options);
  return definePreset({
    rules: [],
    rulesFor({ inLayer }) {
      const adapter = inLayer(names.adapters);
      const infrastructure = names.infrastructure && inLayer(names.infrastructure);
      const technical = infrastructure ? [adapter, infrastructure] : [adapter];

      const core = defineRules({
        "layers/domain": {
          kind: "forbid-import",
          from: inLayer(names.domain),
          target: imports({ anyOf: [{ to: inLayer(names.application) }, { builtin: true }] }),
          message: "Keep domain decisions independent of application code and Node builtins.",
        },
        "layers/dependencies": {
          kind: "forbid-import",
          from: inLayer([names.domain, names.application]),
          target: imports({
            anyOf: [
              ...technical.map((to) => ({ to })),
              { to: composition },
              ...(names.packages ? [{ packages: names.packages }] : []),
            ],
          }),
          message: "Use a port and inject its implementation at composition.",
        },
        "layers/private-adapters": {
          kind: "keep-private",
          from: adapter,
          message: "Keep concrete adapters private and wire them at composition.",
        },
        "layers/adapters": {
          kind: "forbid-import",
          target: imports({
            to: adapter,
            anyOf: [
              { resolution: "package_export" },
              { owner: "different", from: files({ except: [composition] }) },
            ],
          }),
          message:
            "Wire the adapter at composition in its own workspace. Call the feature's public operation elsewhere.",
        },
      });

      if (!infrastructure) return [core];
      return [
        core,
        defineRules("forbid-import", {
          "layers/infrastructure": {
            from: files({ except: [...technical, composition] }),
            target: imports({ to: infrastructure }),
            message: "Access infrastructure from adapters, infrastructure or composition.",
          },
          "layers/private-infrastructure": {
            target: imports({
              to: infrastructure,
              owner: "different",
              resolution: "package_export",
              except: [{ to: files({ role: "entry" }) }],
            }),
            message: "Use a public entry of the infrastructure owner.",
          },
        }),
      ];
    },
  });
}
