import { posix } from "node:path";
import { Minimatch } from "minimatch";
import { isRecord } from "../engine/config/validation.public.ts";
import type { Guidance } from "../linters.ts";
import { configFor, type Host } from "./config-files.ts";
import { requiredPlugin } from "./bun-plugins.ts";
import { eslintSettings } from "./eslint-config.public.ts";
import { printedConfig } from "./flat.public.ts";
import type { Catalog, guidanceFor, Registration } from "./guidance.ts";
import { level, status, type Level } from "./levels.ts";
import type { Context } from "./native.ts";
import type { Declaration } from "./plugins.ts";
import type { NativeFinding } from "./report.ts";
import { checkTypeSettings } from "./type-settings.ts";

type Settings = Map<string, Set<Level>>;
interface Lookup extends Context {
  host: Host;
  canonical: (key: string) => string;
  plugins: Catalog;
  rules: ReturnType<typeof guidanceFor>;
  files: readonly string[];
}

// Oxlint matches relative paths case-sensitively on every platform, including dotfiles.
// The printer already expands *.tsx to **/*.tsx and strips the anchor from ./*.tsx.
function matcher(patterns: Declaration["files"]) {
  if (patterns === undefined) return () => true;

  if (!patterns) return () => undefined;

  const globs = patterns.map((pattern) => {
    if (/[!()[\]\\|]|\{[^}]*\.\./.test(pattern)) return;

    return new Minimatch(pattern, {
      platform: "linux",
      dot: true,
      nocase: false,
      nocomment: true,
      nonegate: true,
      noext: true,
      preserveMultipleSlashes: true,
      optimizationLevel: 0,
    });
  });

  return (file: string) => {
    if (globs.some((glob) => glob?.match(file))) return true;

    return globs.includes(undefined) ? undefined : false;
  };
}

function sections(config: Record<string, unknown>, canonical: Lookup["canonical"]) {
  return [config, ...(Array.isArray(config.overrides) ? config.overrides : [])].map(
    (entry: unknown) => {
      if (!isRecord(entry)) throw new TypeError("Invalid native override.");

      const files = entry.files;
      const rules = isRecord(entry.rules) ? entry.rules : {};
      const patterns =
        Array.isArray(files) && files.every((file) => typeof file === "string") ? files : null;

      return {
        global: files === undefined,
        plugins: Array.isArray(entry.plugins) ? entry.plugins : [],
        matches: matcher(
          files === undefined ? undefined : entry.excludedFiles || entry.ignores ? null : patterns,
        ),
        rules: Object.fromEntries(
          Object.entries(rules).map(([id, value]) => [canonical(id), level(value)]),
        ),
      };
    },
  );
}

function resolveSettings({
  lookup,
  owner,
  files,
}: {
  lookup: Lookup;
  owner: string;
  files: string[];
}) {
  const { root, env, host, plugins, rules, canonical } = lookup;
  const bun = host.engine === "bun";
  const file = files[0];
  const result: Settings = new Map();

  if (!file || !host.printConfig) return { levels: result, config: undefined };

  // Bun's ESLint flavor requires one print per file. Never fan out a command
  // per source for discover. Actual diagnostics still establish activation.
  const eslint = bun && plugins.format === "eslint";
  const print = !eslint || lookup.files.length === 1;
  const config = print
    ? printedConfig({ root, env, ...host.printConfig({ root, env, file, config: owner }) })
    : {};
  const native = sections(config, canonical);
  const local =
    bun && !eslint
      ? plugins.declarations
          .filter((s) => s.configFile === owner || s.configFile === "bunfig.toml")
          .map((s) => ({
            toml: s.configFile === "bunfig.toml",
            global: s.files === undefined,
            plugins: s.plugins ?? [],
            matches: matcher(
              s.files?.map((pattern) =>
                pattern.includes("/") ? pattern.replace(/^\.\//, "") : `**/${pattern}`,
              ) ?? s.files,
            ),
            rules: Object.fromEntries(
              Object.entries(s.rules).map(([id, value]) => [canonical(id), value]),
            ),
          }))
      : [];
  const directory = posix.dirname(owner);
  const keys = [...rules.keys].filter((key) => rules.lookup(key, { owner }));

  for (const id of keys) {
    const levels = new Set<Level>();
    result.set(id, levels);
    // Bun may omit JS plugin settings and inherited overrides in its Oxlint
    // printout. Recover those explicit settings from the declaring sections.
    const declared = local.filter((s) => !s.toml && Object.hasOwn(s.rules, id));
    const toml = local.filter((s) => s.toml && Object.hasOwn(s.rules, id));
    const printed = native.filter((s) => Object.hasOwn(s.rules, id));
    const globals = printed.some((s) => s.global) ? printed : declared;
    const overrides = declared.some((s) => !s.global) ? declared : printed;
    // Bun applies [lint.rules] last, even after inherited overrides.
    const required = bun && !eslint && requiredPlugin(id);
    const ordered = [
      ...globals.filter((s) => s.global),
      ...overrides.filter((s) => !s.global),
      ...toml,
    ].filter(
      (section) =>
        !required ||
        native[0]?.plugins.includes(required) ||
        section.plugins.some((name) => canonical(`${name}/`) === `${required}/`),
    );

    if (!ordered.length) {
      levels.add(
        !print && (eslint || !rules.lookup(id, { owner })?.configFile) ? "unknown" : "disabled",
      );
      continue;
    }

    for (const path of files) {
      let current: Level = "disabled";
      const relative = posix.relative(directory, path);

      for (const section of ordered) {
        const match = section.matches(relative);

        if (match === false) continue;

        const next = section.rules[id] ?? "unknown";
        current = match || current === next ? next : "unknown";
      }

      levels.add(current);
    }
  }

  return { levels: result, config };
}

interface Scope extends Registration {
  levels: Settings;
  reporters?: readonly string[];
}

function read(lookup: Lookup, reporters: string[]): Scope[] {
  const { files, plugins, rules, host } = lookup;

  if (host.engine === "eslint")
    return eslintSettings(lookup, {
      files: [...files],
      names: [...rules.keys],
      configs: plugins.configFiles,
      flags: host.eslintFlags ?? [],
      reporters,
    });

  const scopes: Scope[] = [];
  let rootConfig: Record<string, unknown> | undefined;

  for (const [owner, group] of Map.groupBy(
    files,
    (file) => configFor(file, plugins.configFiles) ?? "",
  )) {
    const { levels, config } = resolveSettings({ lookup, owner, files: group });
    scopes.push({ owner, levels });

    if (!owner.includes("/")) rootConfig = config;
  }

  checkTypeSettings({ ...lookup, format: plugins.format, scopes, rootConfig });

  return scopes;
}

function identity({ name, guideline, configFile }: Guidance) {
  return JSON.stringify([name, guideline, configFile]);
}

// A settings lookup is optional evidence after a completed lint. A native
// diagnostic is always stronger than a disabled or unresolved setting.
export function inspectGuidance(lookup: Lookup, findings?: readonly NativeFinding[]) {
  const { rules, plugins, canonical, files } = lookup;
  let scopes: Scope[];

  try {
    scopes = read(lookup, [...new Set(findings?.map((f) => f.at.file))]);
  } catch (error) {
    if (
      !findings ||
      (lookup.host.engine === "eslint" &&
        findings.some(({ rule }) => rule && rules.fromPlugin(rule)))
    )
      throw error;

    const owners = new Set(files.map((file) => configFor(file, plugins.configFiles) ?? ""));
    scopes = [...owners].map((owner) => ({ owner, levels: new Map() }));
  }

  if (!scopes.length && !findings) return;

  const entries = new Map<string, { entry: Guidance; levels: Set<Level> }>();
  const registration = new Map<string, Scope>();

  for (const scope of scopes) {
    for (const path of scope.reporters ?? []) registration.set(path, scope);

    for (const key of rules.keys) {
      const advice = rules.lookup(key, scope);

      if (!advice) continue;

      const entry =
        advice.configFile || !scope.owner ? advice : { ...advice, configFile: scope.owner };
      const id = identity(entry);
      const evidence = entries.get(id) ?? { entry, levels: new Set<Level>() };

      for (const value of scope.levels.get(key) ?? ["unknown" as const]) evidence.levels.add(value);

      entries.set(id, evidence);
    }
  }

  function at(rule: string, file: string) {
    const scope = registration.get(file);

    if (!scope && lookup.host.engine === "eslint" && rules.fromPlugin(rule)) return;

    return scope ? rules.lookup(canonical(rule), scope) : rules.at(rule, file);
  }

  for (const { rule, at: location, severity } of findings ?? []) {
    if (!rule || severity === "info") continue;

    const entry = at(rule, location.file);

    if (!entry) continue;

    const configFile = entry.configFile ?? configFor(location.file, plugins.configFiles);
    const evidence = entries.get(identity(configFile ? { ...entry, configFile } : entry));

    if (!evidence) continue;

    evidence.levels.delete("unknown");
    evidence.levels.add(severity);
  }

  return {
    at,
    guidance: [...entries.values()].map(({ entry, levels }): Guidance => ({
      ...entry,
      ...status(levels),
    })),
  };
}
