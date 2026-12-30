import { isRecord } from "../engine/config/validation.public.ts";
import type { Host } from "./config-files.ts";
import type { Format } from "./config-root.ts";
import { nativeJson, printedConfig } from "./flat.public.ts";
import type { Level } from "./levels.ts";
import type { Context } from "./native.ts";

type Settings = Map<string, Set<Level>>;
interface Input extends Context {
  host: Host;
  format: Format | undefined;
  canonical: (id: string) => string;
  files: readonly string[];
  scopes: readonly { levels: Settings }[];
  rootConfig: Record<string, unknown> | undefined;
}

// Oxlint's --rules reports the requirements of this installed version.
// Only the root config can enable the type-aware backend for nested packages.
function oxlintStates(data: unknown) {
  if (!Array.isArray(data)) throw new Error("Missing Oxlint rule metadata.");

  const states = new Map<string, Level>();

  for (const entry of data)
    if (isRecord(entry) && entry.scope === "typescript" && typeof entry.value === "string")
      states.set(
        `typescript/${entry.value}`,
        entry.type_aware === true ? "disabled" : entry.type_aware === false ? "enabled" : "unknown",
      );

  return states;
}

// Bun's doctor can report the same rule as both running and skipped when
// projectService applies to only a subset of files. It does not identify owners.
function bunStates({ canonical, scopes }: Input, data: unknown) {
  const states = new Map<string, Level>();
  const rules = isRecord(data) && data.rules;

  if (!isRecord(rules) || !Array.isArray(rules.native) || !Array.isArray(rules.not_run))
    throw new Error("Missing Bun rule metadata.");

  for (const entry of rules.not_run)
    if (isRecord(entry) && entry.reason === "needs_types" && typeof entry.rule === "string")
      states.set(canonical(entry.rule), "disabled");

  for (const rule of rules.native) {
    if (typeof rule !== "string") continue;

    const id = canonical(rule);
    states.set(id, scopes.length > 1 && states.has(id) ? "unknown" : "enabled");
  }

  return states;
}

/** Reconcile typed settings once per inspection. Never run another lint pass. */
export function checkTypeSettings(input: Input) {
  const { host, format, files, scopes, root, env } = input;
  const file = files[0];

  if (!host.inspectTypes || !file) return;

  const prefix = format === "eslint" ? "@typescript-eslint/" : "typescript/";
  const keys = new Set(
    scopes.flatMap(({ levels }) => [...levels.keys()].filter((id) => id.startsWith(prefix))),
  );

  if (!keys.size) return;

  let states: Map<string, Level> | undefined;

  try {
    if (host.engine === "oxlint" && host.printConfig) {
      const { options } =
        input.rootConfig ??
        printedConfig({
          root,
          env,
          ...host.printConfig({ root, env, file, config: "" }),
        });

      if (isRecord(options) && options.typeAware === true) return;
    }

    const data = nativeJson({ root, env, ...host.inspectTypes({ root, env, files }) });
    states = host.engine === "bun" ? bunStates(input, data) : oxlintStates(data);
  } catch {
    // Older hosts can lack metadata. A diagnostic can still establish activation.
  }

  for (const { levels } of scopes)
    for (const id of keys) {
      const current = levels.get(id);

      if (!current || (current.size === 1 && current.has("disabled"))) continue;

      const state = states?.get(id) ?? "unknown";

      if (
        state !== "enabled" ||
        (host.engine === "bun" && scopes.length === 1 && current.has("unknown"))
      )
        levels.set(id, new Set([state]));
    }
}
