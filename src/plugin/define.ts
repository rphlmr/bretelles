import { validateSources } from "../config.ts";
import type { SourceOptions } from "../engine/scan.public.ts";
import { localProject } from "./local-project.ts";
import { isRecord } from "../engine/config/validation.public.ts";
import { isSynchronous, assertVisitor } from "../engine/config/sync.public.ts";
import { createRequire } from "node:module";
import { isAbsolute, relative, sep } from "node:path";
import type { NativeContext, PluginFile, PluginRule, RelatedFiles, Visitors } from "./contract.ts";
import {
  pluginMetadata,
  pluginScope,
  validateRelatedFiles,
  type ScopedPlugin,
} from "./scope.public.ts";
import { resolveImport, type PluginProject, type ImportRequest } from "./modules.public.ts";
import { readSnapshot } from "./snapshot.public.ts";

// The host supplies the exact context, visitors, schema and fix types.
// Bretelles never calls a native factory itself.
type NativeFactory = (...args: never[]) => unknown;
type HostRule = { readonly create: NativeFactory } | { readonly createOnce: NativeFactory };

interface NativeEntry<Name extends string = string> {
  readonly name: Name;
  readonly guideline: string;
  /** Set to [] for a native rule that reports only on the current file. */
  readonly relatedFiles?: RelatedFiles;
  /** A complete rule from the host linter. Passed through by identity, including its metadata. */
  readonly native: HostRule;
}

type Entry<Name extends string = string> =
  | (PluginRule<Name> & { readonly native?: never })
  | (NativeEntry<Name> & { readonly create?: never });
type Definition =
  | (Omit<PluginRule, "name"> & { readonly native?: never })
  | (Omit<NativeEntry, "name"> & { readonly create?: never });

function validNative(value: unknown) {
  if (typeof value !== "object" || value === null) return false;

  if ("create" in value && !isSynchronous(value.create)) return false;

  return "createOnce" in value ? isSynchronous(value.createOnce) : "create" in value;
}

/** Give one helper or complete native rule a short name and a project guideline. */
export function defineRule<const R extends Entry>(rule: R): R {
  if (
    typeof rule?.name !== "string" ||
    !/^[\w.-]+$/.test(rule.name) ||
    typeof rule.guideline !== "string" ||
    !rule.guideline.trim()
  ) {
    throw new TypeError("Provide a short rule name and a non-empty guideline.");
  }

  if (rule.relatedFiles !== undefined) validateRelatedFiles(rule.relatedFiles);

  if ("native" in rule) {
    if ("create" in rule || !validNative(rule.native)) {
      throw new TypeError(
        "Pass a native rule with create or createOnce, without a separate create.",
      );
    }
  } else if (!isSynchronous(rule.create)) {
    throw new TypeError("Provide a synchronous native create function.");
  }

  return Object.freeze<R>({ ...rule });
}

type NamedEntries<T> = {
  [K in keyof T & string]: T[K] & { readonly name: K };
}[keyof T & string];

/**
 * Key rules by short name. Use `create` for Bretelles helpers or `native` for a complete host rule.
 * @example defineRules({ "no-debug": { guideline: "Use the logger.", create: noImports({ from: "src/**", to: { specifier: "debug" } }) } })
 */
export function defineRules<const T extends Readonly<Record<string, Definition>>>(
  rules: T,
): readonly NamedEntries<T>[];
export function defineRules(rules: Readonly<Record<string, Definition>>): readonly Entry[] {
  if (!isRecord(rules)) throw new TypeError("Expected native rules keyed by short name.");

  return Object.entries(rules).map(([name, entry]) => {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some(
        (key) => !["create", "native", "guideline", "relatedFiles"].includes(key),
      )
    ) {
      throw new TypeError(
        `Provide only guideline and create or native, with optional relatedFiles, for rule "${name}".`,
      );
    }

    return defineRule({ ...entry, name });
  });
}

type ProjectLoader =
  | {
      /** Use the shared index. Pass {} for the default sources, or omit for a local plugin. */
      readonly sources?: SourceOptions;
      readonly project?: never;
    }
  | {
      /** Supply an independent index. This callback always owns its data, including under bretelles check. */
      readonly project: (root: string) => PluginProject;
      readonly sources?: never;
    };

/** One native plugin instance owns the lazy caches for a lint session. */
export type PluginOptions<
  Namespace extends string = string,
  Name extends string = string,
> = ProjectLoader & {
  /** Namespace in the linter configuration. */
  readonly name: Namespace;
  /** Project-defined rules. Severity and activation stay in the native config. */
  readonly rules: readonly Entry<Name>[];
  /** Optional resolver for import-only plugins. Return a root-relative path or undefined. */
  readonly resolve?: (request: ImportRequest & { root: string }) => string | undefined;
};

function localPath(root: string, path: string) {
  const file = relative(root, path);

  if (isAbsolute(file) || file === ".." || file.startsWith(`..${sep}`)) return;

  return file.split(sep).join("/");
}

function session(root: string, options: PluginOptions) {
  const identity = {};
  const snapshot = options.sources && readSnapshot(root);
  let project: PluginProject | undefined = snapshot?.project;
  function load() {
    project ??= options.sources ? localProject(root, options.sources) : options.project?.(root);

    if (!project)
      throw new Error(
        `Provide sources or a project loader for "${options.name}" to use multi-file helpers.`,
      );

    return project;
  }

  return (context: NativeContext): PluginFile | undefined => {
    const file = localPath(root, context.filename);

    if (!file) return;

    const filename = context.filename;
    let requireFromFile: ReturnType<typeof createRequire> | undefined;

    return {
      file,
      session: identity,
      get project() {
        return load();
      },
      focused: snapshot?.focused ?? false,
      resolve(request) {
        if (options.resolve) return options.resolve({ root, ...request });

        if (options.sources || options.project) {
          const facts = load();
          const target = resolveImport(facts, request);
          return target && facts.files.has(target) ? target : undefined;
        }

        try {
          requireFromFile ??= createRequire(filename);
          const path = requireFromFile.resolve(request.specifier);
          const local = isAbsolute(path) ? localPath(root, path) : undefined;
          return local?.split("/").includes("node_modules") ? undefined : local;
        } catch {
          return;
        }
      },
    };
  };
}

interface NativeRule {
  readonly meta: { type: "problem"; schema: [] };
  create(context: NativeContext): Visitors;
}

type Plugin<Namespace extends string, Rules extends Entry> = ScopedPlugin & {
  meta: { name: Namespace };
  rules: [Rules] extends [PluginRule]
    ? Record<Rules["name"], NativeRule>
    : { [R in Rules as R["name"]]: R extends NativeEntry ? R["native"] : NativeRule };
  guidelines: Record<`${Namespace}/${Rules["name"]}`, { guideline: string }>;
  reset(): void;
};

/**
 * Register helpers and native rules in the same plugin. A native rule keeps all host capabilities.
 * Each CLI invocation loads a fresh instance. In persistent hosts call reset between runs.
 * Loading the plugin alone reads no project files.
 */
export function definePlugin<const Namespace extends string, const R extends Entry>(
  options: PluginOptions<Namespace> & { readonly rules: readonly R[] },
): Plugin<Namespace, R>;
export function definePlugin({ name, rules, ...options }: PluginOptions) {
  if (typeof name !== "string" || !/^(@[\w.-]+\/)?[\w.-]+$/.test(name))
    throw new TypeError("Provide a plugin namespace.");

  if (options.sources !== undefined) {
    if (options.project !== undefined)
      throw new TypeError("Choose sources or a custom project loader.");

    validateSources(options.sources);
  }

  if (options.project !== undefined) assertVisitor(options.project);

  if (options.resolve !== undefined) assertVisitor(options.resolve);

  const sessions = new Map<string, ReturnType<typeof session>>();
  const native: Record<string, NativeRule | HostRule> = Object.create(null);
  const guidelines: Record<string, { guideline: string }> = Object.create(null);

  for (const entry of rules) {
    const rule = defineRule(entry);

    if (native[rule.name]) throw new TypeError(`Duplicate plugin rule "${rule.name}".`);

    guidelines[`${name}/${rule.name}`] = { guideline: rule.guideline };

    if ("native" in rule) {
      native[rule.name] = rule.native;
      continue;
    }

    native[rule.name] = {
      meta: { type: "problem", schema: [] },
      create(context: NativeContext) {
        let lookup = sessions.get(context.cwd);

        if (!lookup) {
          lookup = session(context.cwd, { name, rules, ...options });
          sessions.set(context.cwd, lookup);
        }

        const file = lookup(context);

        return file ? rule.create(context, file) : {};
      },
    };
  }

  const plugin = {
    meta: { name },
    rules: native,
    guidelines,
    relatedFiles: pluginScope(rules, !!(options.sources || options.project) && !options.resolve),
    reset() {
      sessions.clear();
    },
  };

  return Object.defineProperty(plugin, pluginMetadata, { value: { sources: options.sources } });
}
