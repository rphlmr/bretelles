import { validateSources } from "../config.ts";
import { formatList } from "../formats/contract.public.ts";
import { sharedSources } from "../linters.ts";
import { isDeepStrictEqual } from "node:util";
import type { SourceOptions } from "../engine/scan.public.ts";
import { localProject } from "./local-project.ts";
import { isRecord } from "../engine/config/validation.public.ts";
import { isSynchronous, assertVisitor } from "../engine/config/sync.public.ts";
import { createRequire } from "node:module";
import { isAbsolute, relative, sep } from "node:path";
import type {
  HostRule,
  NativeContext,
  PluginFile,
  PluginRule,
  RuleFactory,
  SyntaxNode,
  Visitors,
} from "./contract.ts";
import {
  indexUse,
  pluginMetadata,
  pluginScope,
  validateRelatedFiles,
  type ScopedPlugin,
} from "./scope.public.ts";
import { resolveImport, type PluginProject, type ImportRequest } from "./modules.public.ts";
import { readSnapshot } from "./snapshot.public.ts";
import { bindComponent } from "./component.ts";
import { recordComponent } from "./component-log.public.ts";

type Definition = Omit<PluginRule, "name">;

function validNative(value: unknown) {
  if (typeof value !== "object" || value === null) return false;

  if ("create" in value && !isSynchronous(value.create)) return false;

  return "createOnce" in value ? isSynchronous(value.createOnce) : "create" in value;
}

/** Give one helper or complete native rule a short name and a project guideline. */
export function defineRule<const R extends PluginRule>(entry: R): R {
  if (
    typeof entry?.name !== "string" ||
    !/^[\w.-]+$/.test(entry.name) ||
    typeof entry.guideline !== "string" ||
    !entry.guideline.trim()
  ) {
    throw new TypeError("Provide a short rule name and a non-empty guideline.");
  }

  for (const key of Object.keys(entry)) {
    if (!["name", "guideline", "rule", "relatedFiles"].includes(key))
      throw new TypeError(
        `Unknown "${key}" in rule "${entry.name}". Use guideline and rule, with optional relatedFiles.`,
      );
  }

  if (entry.relatedFiles !== undefined) validateRelatedFiles(entry.relatedFiles);

  if (!isSynchronous(entry.rule) && !validNative(entry.rule))
    throw new TypeError(
      `Provide a synchronous helper or a native rule with create or createOnce for "${entry.name}".`,
    );

  return Object.freeze<R>({ ...entry });
}

type NamedEntries<T> = {
  [K in keyof T & (string | number)]: T[K] & { readonly name: `${K}` };
}[keyof T & (string | number)];

/**
 * Key rules by short name. Each rule accepts a Bretelles helper or a complete host rule.
 * @example defineRules({ "no-debug": { guideline: "Use the logger.", rule: noImports({ from: "src/**", to: { specifier: "debug" } }) } })
 */
export function defineRules<const T extends Readonly<Record<string, Definition>>>(
  rules: T,
): readonly NamedEntries<T>[];
export function defineRules(rules: Readonly<Record<string, Definition>>): readonly PluginRule[] {
  if (!isRecord(rules)) throw new TypeError("Expected rules keyed by short name.");

  return Object.entries(rules).map(([name, entry]) => {
    if (!isRecord(entry) || "name" in entry) {
      throw new TypeError(
        `Provide only guideline and rule, with optional relatedFiles, for rule "${name}".`,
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
  readonly rules: readonly PluginRule<Name>[];
  /** Optional resolver for import-only plugins. Return a root-relative path or undefined. */
  readonly resolve?: (request: ImportRequest & { root: string }) => string | undefined;
};

function localPath(root: string, path: string) {
  const file = relative(root, path);

  if (isAbsolute(file) || file === ".." || file.startsWith(`..${sep}`)) return;

  return file.split(sep).join("/");
}

function reporter(context: unknown) {
  if (
    !context ||
    typeof context !== "object" ||
    !("id" in context) ||
    typeof context.id !== "string" ||
    !("filename" in context) ||
    typeof context.filename !== "string" ||
    !("physicalFilename" in context) ||
    typeof context.physicalFilename !== "string" ||
    context.filename === context.physicalFilename ||
    !("cwd" in context) ||
    typeof context.cwd !== "string"
  )
    return;

  const file = localPath(context.cwd, context.physicalFilename);
  const path = localPath(context.cwd, context.filename);

  if (file && path?.startsWith(`${file}/`))
    recordComponent({ kind: "reporter", file, reporter: path, rule: context.id });
}

// Only the ESLint CLI pass has the real generated filenames. Forward the
// original receiver and arguments, including for frozen rules with private state.
function observedRule(rule: HostRule): HostRule {
  if (!process.env.BRETELLES_ESLINT_REPORTERS || !("create" in rule)) return rule;

  const observed = {
    get meta() {
      return "meta" in rule ? rule.meta : undefined;
    },
    create(...args: never[]) {
      reporter(args[0]);
      return rule.create(...args);
    },
  };
  Object.setPrototypeOf(observed, rule);

  return observed;
}

function hostProject(settings: unknown, plugin: { name: string; sources: SourceOptions }) {
  const value =
    typeof settings === "object" && settings && "bretelles" in settings
      ? settings.bretelles
      : undefined;

  if (value === undefined) return { ...plugin.sources, formats: [] };

  if (!isRecord(value) || Object.keys(value).some((key) => key !== "formats" && key !== "sources"))
    throw new TypeError("Use settings from defineBretelles() for settings.bretelles.");

  const sources = value.sources;

  if (sources !== undefined) validateSources(sources);

  return { ...sharedSources(sources, [plugin]), formats: formatList.parse(value.formats) };
}

function session(root: string, options: PluginOptions) {
  const identity = {};
  let shared: ReturnType<typeof readSnapshot> | null;
  function snapshot() {
    if (shared === undefined) shared = options.sources ? (readSnapshot(root) ?? null) : null;

    return shared;
  }
  let project: PluginProject | undefined;
  let selection: ReturnType<typeof hostProject> | undefined;
  function load(context: NativeContext) {
    const sharedProject = snapshot()?.project;

    if (sharedProject) return sharedProject;

    if (options.sources) {
      const current = hostProject(context.settings, {
        name: options.name,
        sources: options.sources,
      });

      if (selection && !isDeepStrictEqual(selection, current))
        throw new Error("Use the same settings.bretelles across files in a lint session.");

      selection ??= current;
      project ??= localProject(root, selection);
    } else project ??= options.project?.(root);

    if (!project)
      throw new Error(
        `Provide sources or a project loader for "${options.name}" to use multi-file helpers.`,
      );

    return project;
  }

  return (context: NativeContext): PluginFile | undefined => {
    const filename = context.physicalFilename ?? context.filename;
    const file = localPath(root, filename);

    if (!file) return;

    if (process.env.BRETELLES_ESLINT_REPORTERS) reporter(context);

    let active: PluginProject | undefined;
    const currentProject = () => (active ??= load(context));
    let requireFromFile: ReturnType<typeof createRequire> | undefined;

    const input: PluginFile = {
      file,
      session: identity,
      get project() {
        return currentProject();
      },
      get focused() {
        return snapshot()?.focused ?? false;
      },
      resolve(request) {
        if (options.resolve) return options.resolve({ root, ...request });

        if (options.sources || options.project) {
          const facts = currentProject();
          const target = resolveImport(facts, request);
          return target && (facts.sources ?? facts.files).has(target) ? target : undefined;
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

    if (options.sources || options.project) bindComponent(context, input);

    return input;
  };
}

interface NativeRule {
  readonly meta: { type: "problem"; schema: [] };
  create<Node extends SyntaxNode = SyntaxNode>(context: NativeContext<Node>): Visitors<Node>;
}

type RegisteredRule<R> = R extends RuleFactory ? NativeRule : R;

/** Rules and guidelines share local keys. The native registration supplies the namespace. */
export interface Plugin<Namespace extends string, Rules extends PluginRule> extends ScopedPlugin {
  meta: { name: Namespace };
  rules: [Rules["rule"]] extends [RuleFactory]
    ? Record<Rules["name"], NativeRule>
    : { [R in Rules as R["name"]]: RegisteredRule<R["rule"]> };
  guidelines: Record<Rules["name"], { guideline: string }>;
  reset(): void;
}

/**
 * Register helpers and native rules in the same plugin. A native rule keeps all host capabilities.
 * Each CLI invocation loads a fresh instance. In persistent hosts call reset between runs.
 * Loading the plugin alone reads no project files.
 */
export function definePlugin<const Namespace extends string, const R extends PluginRule>(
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
  const indexed: string[] = [];
  const importRules: string[] = [];

  for (const entry of rules) {
    const { name: id, guideline, rule } = defineRule(entry);

    if (native[id]) throw new TypeError(`Duplicate plugin rule "${id}".`);

    const use = indexUse(rule);

    if ((use === "required" || use === "imports") && !options.sources && !options.project)
      throw new TypeError(
        `Provide sources or a project loader for "${name}/${id}" to use multi-file helpers.`,
      );

    if (use !== "local") indexed.push(id);

    if (use === "imports") importRules.push(id);

    guidelines[id] = { guideline };

    if (typeof rule !== "function") {
      native[id] = observedRule(rule);
      continue;
    }

    native[id] = {
      meta: { type: "problem", schema: [] },
      create<Node extends SyntaxNode>(context: NativeContext<Node>): Visitors<Node> {
        let lookup = sessions.get(context.cwd);

        if (!lookup) {
          lookup = session(context.cwd, { name, rules, ...options });
          sessions.set(context.cwd, lookup);
        }

        const file = lookup(context);

        return file ? rule(context, file) : {};
      },
    };
  }

  const canPlan = !!(options.sources || options.project) && !options.resolve;
  const plugin = {
    meta: { name },
    rules: native,
    guidelines,
    relatedFiles: pluginScope(rules, canPlan),
    reset() {
      sessions.clear();
    },
  };

  // Flat config authors commonly add configs with { ...plugin, configs }. Keep the
  // registration on that copy without exposing SDK data in native JSON or string keys.
  return Object.defineProperty(plugin, pluginMetadata, {
    enumerable: true,
    value: {
      sources: options.sources,
      indexed,
      importRules,
      plan(active: ReadonlySet<string>) {
        return pluginScope(
          rules.filter((rule) => active.has(rule.name)),
          canPlan,
        );
      },
    },
  });
}
