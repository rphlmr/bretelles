import { capture } from "../definitions/output.public.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import * as z from "zod";

import type { Context } from "./native.ts";
import { level } from "./levels.ts";
import { configFor } from "./config-files.ts";
import { isBretellesPlugin } from "./plugins.ts";
import { pluginMetadata } from "../plugin/scope.public.ts";
import { astroProcessors } from "./astro-processors.ts";

const Request = z.object({
  files: z.array(z.string()),
  names: z.array(z.string()),
  flags: z.array(z.string()),
  configs: z.array(z.string()),
  reporters: z.array(z.string()).default([]),
  importsOnly: z.boolean().default(false),
});

interface EffectiveConfig {
  rules?: Record<string, unknown>;
  plugins?: Record<string, unknown>;
  processor?: unknown;
}

interface ProjectESLint {
  calculateConfigForFile(file: string): Promise<EffectiveConfig | undefined>;
}

// A single flat config may bind the same ID to different plugin objects in
// disjoint file groups. Let ESLint choose each registration, including aliases.
function registered(
  config: EffectiveConfig,
  { names, importsOnly }: Pick<z.output<typeof Request>, "names" | "importsOnly">,
) {
  const advice: [string, string][] = [];

  for (const id of names) {
    const split = id.lastIndexOf("/");

    if (split < 0) continue;

    const plugin = config.plugins?.[id.slice(0, split)];

    if (!isBretellesPlugin(plugin)) continue;

    const rule = id.slice(split + 1);

    if (
      importsOnly &&
      (!plugin[pluginMetadata].importRules?.includes(rule) ||
        level(config.rules?.[id] ?? 0) === "disabled")
    )
      continue;

    const entry = plugin.guidelines[rule];

    if (entry) advice.push([id, entry.guideline]);
  }

  return advice;
}

interface Group {
  owner: string;
  clientScripts: boolean;
  advice: [string, string][];
  reporters: string[];
  levels: Map<string, Set<string>>;
}

// One loader per run. Group by effective registration to avoid a response
// proportional to the number of files times the number of rules.
async function inspect() {
  const { files, names, flags, configs, reporters, importsOnly } = Request.parse(
    JSON.parse(readFileSync(0, "utf8")),
  );
  const { ESLint }: { ESLint: new (options: { flags: string[] }) => ProjectESLint } = createRequire(
    resolve("package.json"),
  )("eslint");
  const eslint = new ESLint({ flags });
  const result = new Map<string, Group>();
  const reported = new Set(reporters);
  const known = new WeakMap<EffectiveConfig, [string, string][]>();
  const processors = new Map<string, readonly unknown[]>();

  for (const file of files) {
    const config = await eslint.calculateConfigForFile(file);

    if (!config) continue;

    const owner = configFor(file, configs) ?? "";
    const advice = known.get(config) ?? registered(config, { names, importsOnly });
    known.set(config, advice);

    if (importsOnly && file.endsWith(".astro") && config.processor && !processors.has(owner))
      processors.set(owner, await astroProcessors(owner));

    const clientScripts = !!processors.get(owner)?.includes(config.processor);
    // Keep distinct severities for physical files and virtual scripts, even
    // when both register the same plugin under the same name.
    const importLevels = importsOnly
      ? advice.map(([name]) => [name, level(config.rules?.[name])] as const)
      : [];
    const key = JSON.stringify([owner, advice, clientScripts, importLevels]);
    const entry: Group = result.get(key) ?? {
      owner,
      advice,
      clientScripts,
      reporters: [],
      levels: new Map(importLevels.map(([name, value]) => [name, new Set<string>([value])])),
    };

    if (importsOnly || reported.has(file)) entry.reporters.push(file);

    if (!importsOnly)
      for (const name of names) {
        const current = entry.levels.get(name) ?? new Set<string>();
        current.add(level(config.rules?.[name] ?? 0));
        entry.levels.set(name, current);
      }

    result.set(key, entry);
  }

  writeFileSync(
    3,
    JSON.stringify(
      [...result.values()].map(({ levels, ...group }) => ({
        ...group,
        levels: [...levels].map(([id, values]) => [id, [...values]]),
      })),
    ),
  );
}

// A flat config can import this module through bretelles/eslint. Let module
// evaluation finish before ESLint waits for the config to load.
if (import.meta.main) void inspect();

const Response = z.array(
  z.object({
    owner: z.string(),
    clientScripts: z.boolean(),
    advice: z.array(z.tuple([z.string(), z.string()])),
    reporters: z.array(z.string()),
    levels: z.array(
      z.tuple([z.string(), z.array(z.enum(["error", "warning", "disabled", "unknown"]))]),
    ),
  }),
);

export function eslintSettings(context: Context, input: z.input<typeof Request>) {
  using result = capture({
    program: process.execPath,
    args: ["--experimental-import-meta-resolve", import.meta.filename],
    root: context.root,
    env: context.env,
    input: JSON.stringify(input),
    descriptor: 3,
  });

  if (result.error) throw result.error;

  const output = result.text("ESLint configuration");

  if (result.status !== 0 || !output)
    throw new Error(`Could not inspect ESLint configuration. ${result.stderr}`);

  return Response.parse(JSON.parse(output)).map(
    ({ owner, reporters, advice, levels, clientScripts }) => ({
      owner,
      clientScripts,
      reporters,
      advice: new Map(advice),
      levels: new Map(levels.map(([name, values]) => [name, new Set(values)])),
    }),
  );
}

export function unconfirmedRules(
  context: Context,
  input: Omit<z.input<typeof Request>, "configs">,
) {
  const groups = eslintSettings(context, { ...input, configs: [] });
  return input.names.filter(
    (name) =>
      !groups.some(
        ({ levels }) => levels.get(name)?.has("error") || levels.get(name)?.has("warning"),
      ),
  );
}
