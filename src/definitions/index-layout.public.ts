import { z } from "zod";

import type { Source } from "../engine/model/contract.ts";
import { resolveOptions } from "../engine/config/resolve.public.ts";
import { isRecord, parseDefinition } from "../engine/config/validation.public.ts";
import { indexSources, isSource } from "../engine/ownership/contract.ts";
import { ProjectPathSchema } from "./contract.ts";
import { createLayoutScan, prepareLayout, type Layout } from "./layout.ts";

const InventorySchema = z.strictObject({
  files: z.array(ProjectPathSchema).readonly(),
  workspaces: z.array(ProjectPathSchema).readonly().exactOptional(),
  layout: z.custom<Layout>(isRecord, "Use a layout object.").exactOptional(),
});

/** Index a standalone layout using literal source paths and workspace directories, without reading files or applying presets and rules. */
export function indexLayout(input: z.input<typeof InventorySchema>): ReadonlyMap<string, Source> {
  const { files, workspaces, layout } = parseDefinition(InventorySchema, input);
  const canonical = [...new Set(files.filter(isSource))].toSorted();
  const plan = prepareLayout(layout, { publicOnly: false, featuresIn: [] });
  const { conventions, bindInventory } = createLayoutScan(plan);
  // Validate directories and selector results through the same boundary as a project scan.
  const { policy, withInventory } = resolveOptions({ extends: [conventions] });
  const ownership = plan.bind && bindInventory(canonical).ownership;

  return indexSources({
    files: canonical,
    workspaces: new Set(workspaces),
    conventions: ownership ? withInventory({ owner: ownership.owner }) : policy,
  });
}
