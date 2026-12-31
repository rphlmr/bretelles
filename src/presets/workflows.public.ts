import { z } from "zod";
import {
  DirectoriesSchema,
  PackageNameSchema,
  SegmentSchema,
  SourceFileSchema,
} from "../definitions/contract.ts";
import { defineRules } from "../definitions/rules.public.ts";
import { files, imports } from "../definitions/selectors.public.ts";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { definePreset } from "../plugins.ts";

export interface WorkflowsOptions {
  /** Look for marked owners in these roots. Also check every public entry here. */
  readonly under: string | readonly string[];
  /** File at the owner's root, defaulting to workflow.public.ts. */
  readonly marker?: string;
  /** Additional public API roots, e.g. a renderer that observes the workflows. */
  readonly publicUnder?: string | readonly string[];
  /** Limit imports to this workflow, xstate and these external packages or workspace exports. Omit for open imports. */
  readonly dependencies?: readonly string[];
}

const WorkflowsSchema = z.strictObject({
  under: DirectoriesSchema,
  marker: SegmentSchema.pipe(SourceFileSchema).default("workflow.public.ts"),
  publicUnder: DirectoriesSchema.exactOptional(),
  dependencies: z.array(PackageNameSchema).readonly().exactOptional(),
});

const effects = [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "WebTransport",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "clearImmediate",
  "navigator.sendBeacon",
];

/**
 * Forbid network globals and timers in marked owners. Keep direct xstate and @xstate/react
 * imports out of public entries even if no owner is marked. Use testDeclarations to check
 * types inferred through private files.
 */
export function workflows(options: WorkflowsOptions) {
  const { under, marker, publicUnder, dependencies } = parseDefinition(WorkflowsSchema, options);
  const entries = files({ under: [under, publicUnder ?? []].flat(), role: "entry" });
  return definePreset({
    rules: [
      defineRules("forbid-import", {
        "workflow/api": {
          from: entries,
          target: imports({ packages: ["xstate", "@xstate/react"] }),
          message: "Expose business snapshots and intents. Keep XState in the private machine.",
        },
      }),
    ],
    rulesFor({ markedOwners }) {
      const workflow = markedOwners({ under, marker });
      const globals = defineRules("forbid-global", {
        "workflow/effects": {
          from: workflow.files,
          names: effects,
          message: (name) => `Inject the effect through a port instead of using global ${name}.`,
        },
      });
      const timers = defineRules("forbid-import", {
        "workflow/timers": {
          from: workflow.files,
          phase: "runtime",
          target: imports({ packages: ["node:timers", "timers"] }),
          message: "Let the machine own delays and retries. Inject the clock for tests.",
        },
      });
      if (!dependencies) return [globals, timers];
      return [
        globals,
        timers,
        defineRules("forbid-import", {
          "workflow/portable": {
            from: workflow.files,
            target: imports({
              except: [
                { owner: "same", to: workflow.files },
                { specifier: "xstate", resolution: "external" },
                ...(dependencies.length
                  ? [
                      imports({
                        packages: dependencies,
                        anyOf: [{ resolution: "external" }, { resolution: "package_export" }],
                      }),
                    ]
                  : []),
              ],
            }),
            message: "Keep the workflow portable. Inject the dependency through a port.",
          },
        }),
      ];
    },
  });
}
