import type { Guidance } from "../linters.ts";
import { configFor } from "./config-files.ts";
import type { discover } from "./catalog.ts";

export type Catalog = ReturnType<typeof discover>;
export interface Registration {
  owner: string;
  advice?: ReadonlyMap<string, string>;
}

const identity = (id: string, owner: string) => JSON.stringify([id, owner]);

/** The native file that reports a violation owns its advice, even for an incoming edge. */
export function guidanceFor({
  plugins,
  explicit,
  canonical,
  label,
}: {
  plugins: Catalog;
  explicit: ReadonlyMap<string, Guidance>;
  canonical: (name: string) => string;
  label: string;
}) {
  const variants = new Map<string, Map<string, Guidance>>();
  const catalog = [...explicit.values()];
  const keys = new Set(explicit.keys());

  for (const entry of plugins.guidance) {
    const key = canonical(entry.name);

    if (explicit.has(key)) continue;

    keys.add(key);
    const id = identity(key, entry.configFile ?? "");
    const choices = variants.get(id) ?? new Map<string, Guidance>();

    if (!choices.has(entry.guideline)) catalog.push(entry);

    choices.set(entry.guideline, entry);
    variants.set(id, choices);
  }

  function lookup(key: string, { owner, advice }: Registration) {
    const direct = explicit.get(key);

    if (direct) return direct;

    if (advice) {
      const guideline = advice.get(key);
      return guideline ? { name: key, guideline, configFile: owner } : undefined;
    }

    const local = variants.get(identity(key, owner));
    const global = variants.get(identity(key, "bunfig.toml"));
    const selected = local ?? global;

    if (!selected) return;

    const entry = selected.values().next().value;

    if (
      plugins.conflicts.includes(key) ||
      selected.size > 1 ||
      (global && (global.size > 1 || (entry && !global.has(entry.guideline))))
    )
      throw new Error(
        `Conflicting ${label} plugin guidelines for "${key}" in ${owner}. Use separate plugin names or an explicit guideline.`,
      );

    return entry;
  }

  return {
    keys,
    lookup,
    catalog,
    assertUnambiguous() {
      for (const { name, configFile } of plugins.guidance)
        lookup(canonical(name), { owner: configFile ?? "" });
    },
    fromPlugin(rule: string) {
      const key = canonical(rule);
      return keys.has(key) && !explicit.has(key);
    },
    at(rule: string, file: string) {
      const owner = configFor(file, plugins.configFiles) ?? "";
      return lookup(canonical(rule), { owner });
    },
  };
}
