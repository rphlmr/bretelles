import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "../engine/config/validation.public.ts";
import { matchesOverride, patterns, type Override } from "./overrides.ts";

// Resolve from the config that chose the processor. A plugin can publish
// Astro's metadata and its own base preset while replacing the processor.
export async function astroProcessors(owner: string): Promise<readonly unknown[]> {
  const parent = pathToFileURL(resolve(owner)).href;

  try {
    const { default: plugin }: { default: unknown } = await import(
      import.meta.resolve("eslint-plugin-astro", parent)
    );

    if (!isRecord(plugin) || !isRecord(plugin.processors)) return [];

    const { processors } = plugin;
    return [
      ...new Set(
        [".astro", "astro", "client-side-ts"].map((key) => processors[key]).filter(Boolean),
      ),
    ];
  } catch {
    // Without an independently resolved export, a missing visit is unproven.
    return [];
  }
}

interface FlatSection {
  plugins?: unknown;
  processor?: unknown;
  files?: unknown;
  basePath?: unknown;
}

// --print-config preserves string references and prints the metadata of objects.
function printedName(processor: unknown) {
  if (typeof processor === "string") return processor;

  if (!isRecord(processor) || !isRecord(processor.meta)) return;

  const { name, version } = processor.meta;

  if (typeof name !== "string") return;

  return typeof version === "string" && version ? `${name}@${version}` : name;
}

export interface ProcessorCandidate {
  name: string;
  processor: number;
  scopes: Override[];
}

function scope(section: FlatSection) {
  // A base path changes the origin of the globs. Keep the candidate in
  // doubt, as for unsupported patterns and ignores.
  return section.basePath ? {} : patterns(section, true);
}

export async function bunAstroProcessors(owner: string, sections: readonly FlatSection[]) {
  const candidates: ProcessorCandidate[] = [];

  if (!sections.some((section) => section.processor)) return candidates;

  const official = await astroProcessors(owner);

  if (!official.length) return candidates;

  for (const section of sections) {
    const reference = section.processor;
    const name = printedName(reference);

    if (!name) continue;

    if (typeof reference !== "string") {
      candidates.push({ name, processor: official.indexOf(reference), scopes: [scope(section)] });
      continue;
    }

    const split = name.lastIndexOf("/");
    const alias = name.slice(0, split);
    const key = name.slice(split + 1);

    for (const registration of sections) {
      if (!isRecord(registration.plugins) || !Object.hasOwn(registration.plugins, alias)) continue;

      const plugin = registration.plugins[alias];
      const processor =
        isRecord(plugin) && isRecord(plugin.processors) ? plugin.processors[key] : undefined;
      candidates.push({
        name,
        processor: official.indexOf(processor),
        scopes: [scope(section), scope(registration)],
      });
    }
  }

  return candidates;
}

// Only the native host chooses the active name. Exclude provably unrelated
// registrations before checking that the remaining name identifies one export.
export function ownsBunClient({
  candidates,
  name,
  file,
}: {
  candidates: readonly ProcessorCandidate[] | undefined;
  name: string;
  file: string;
}) {
  const choices = new Set<number>();

  for (const candidate of candidates ?? []) {
    if (candidate.name !== name) continue;

    if (candidate.scopes.some((filter) => matchesOverride(filter)(file) === false)) continue;

    choices.add(candidate.processor);
  }

  return choices.size === 1 && !choices.has(-1);
}
