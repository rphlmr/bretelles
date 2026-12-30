import { ProjectPathSchema } from "../definitions/contract.public.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import type { PluginRule, RelatedFiles, RuleFactory } from "./contract.ts";
import type { PluginProject } from "./modules.public.ts";
import { yielded } from "./yielded.ts";

// Separate SDK installations and native config loaders must agree on this marker.
export const pluginMetadata = Symbol.for("bretelles.plugin.v2");

/** A native plugin can bound its reporting files without running any visitors. */
export interface ScopedPlugin {
  /** Return undefined for a plugin with an unknown reporting scope. */
  readonly relatedFiles: (project: PluginProject) => ReadonlySet<string> | undefined;
}

const selector = Symbol.for("bretelles.relatedFiles.v1");
type ScopedFactory = RuleFactory & { readonly [selector]?: RelatedFiles };

// Reporting on the current file alone does not mean a helper can run without
// the index. For example, onEach reads indexed facts for the current file.
const capability = Symbol.for("bretelles.index.v1");
type Capability = "required" | "local" | "imports";
type KnownFactory = RuleFactory & { readonly [capability]?: Capability };

export function indexUse(rule: PluginRule["rule"]) {
  return typeof rule === "function" ? (rule as KnownFactory)[capability] : "local";
}

export function indexed<T extends RuleFactory>(create: T): T {
  return Object.defineProperty(create, capability, { value: "required" });
}

// Unlike a syntax visitor, an indexed import rule needs a native visit for every
// selected edge, including those outside a component's script blocks.
export function indexedImports(create: RuleFactory) {
  return withRelatedFiles(
    Object.defineProperty(create, capability, { value: "imports" }),
    importers,
  );
}

export function syntaxOnly<T extends RuleFactory>(create: T): T {
  return withRelatedFiles(Object.defineProperty(create, capability, { value: "local" }), []);
}

// Keep the factory's exact visitor type. Wrapping a factory loses its guarantee by default.
export function withRelatedFiles<T extends RuleFactory>(create: T, files: RelatedFiles): T {
  return Object.defineProperty(create, selector, { value: files });
}

export function validateRelatedFiles(files: RelatedFiles) {
  if (Array.isArray(files)) {
    for (const file of files) ProjectPathSchema.parse(file);
  } else assertVisitor(files, { allowGenerator: true });
}

export function pluginScope(
  rules: readonly PluginRule[],
  canPlan: boolean,
): ScopedPlugin["relatedFiles"] {
  const plans = new Set<RelatedFiles>();

  for (const { rule, relatedFiles } of rules) {
    const known = typeof rule === "function" && (rule as ScopedFactory)[selector];

    if (!canPlan || (!known && !relatedFiles)) return () => undefined;

    if (known) plans.add(known);

    if (relatedFiles) plans.add(relatedFiles);
  }

  return (project) => {
    const result = new Set<string>();

    for (const plan of plans) {
      const files = typeof plan === "function" ? plan(project) : plan;

      if (files === undefined) return;

      for (const file of yielded(files, "relatedFiles")) result.add(ProjectPathSchema.parse(file));
    }

    return result;
  };
}

/** Import rules report on the importing module, even when only its dependency was selected. */
export function* importers(project: PluginProject) {
  for (const { file, dependencies } of project.modules.values()) {
    if (dependencies.some(({ target }) => target && project.selected.has(target))) yield file;
  }
}
