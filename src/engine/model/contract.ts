/** A source location relative to the project root. Lines and UTF-16 columns start at one. */
export interface Location {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/** Cooked string text or the static part before the first template substitution. */
export interface StringLiteralSite extends Location {
  readonly kind: "string" | "template-prefix";
  readonly value: string;
  /** A direct element of an array literal, ignoring surrounding parentheses. */
  readonly arrayElement: boolean;
}

/** Runtime edges include empty imports and inline type specifiers that can leave a side effect. */
export type Phase = "runtime" | "type";

export const traversalModes = ["runtime", "all"] as const;
export type Traversal = (typeof traversalModes)[number];
export const externalStatuses = ["resolved", "declaration", "unresolved", "builtin"] as const;

/** A member requested from a module. A null name means the whole namespace escapes. */
export interface Selection {
  readonly name: string | null;
  readonly phase: Phase;
}

/** Facts about an import before applying the project's boundary rules. */
export interface Dependency extends Location {
  readonly specifier: string;
  /** Nearest project-relative tsconfig.json or jsconfig.json, when one supplies the options. */
  readonly tsconfig?: string;
  /** Provenance for an external leaf. A declaration alone cannot identify a runtime package. */
  readonly external?: {
    readonly status: (typeof externalStatuses)[number];
    readonly package?: string;
    readonly subpath?: string;
    readonly declarationPackage?: string;
  };
  /** Project-relative path of a resolved local non-source file, including JSON. */
  readonly asset?: string;
  /** A known Node loader has a base that cannot be established statically. */
  readonly unknownRequireBase?: true;
  readonly target: string | null;
  readonly resolution:
    | "source"
    | "package_export"
    | "external"
    | "missing"
    | "outside"
    | "undeclared"
    | "asset";
  readonly phase: Phase;
  readonly selections: readonly Selection[];
  /** Only on a runtime edge whose inline type names resolved to a separate destination. */
  readonly inlineTypes?: readonly Selection[];
  /** Original value names directly forwarded by this importer. Null represents a namespace. */
  readonly forwarded?: readonly (string | null)[];
}

/** A named or wildcard export that refers to a binding in another module. */
export interface Forward {
  readonly dependency: Dependency;
  readonly exported: string | null;
  readonly member: Selection;
  /** Ownership can follow a projection without assuming it preserves value identity. */
  readonly derived?: true;
}

/** Local names count in a public list without adding edges to the dependency graph. */
export type ExportBinding =
  | Forward
  | { readonly exported: string; readonly member: Selection; readonly dependency?: never };

/** A list is eligible only when every item directly names an imported binding. */
export type PublicAlias = Location &
  (
    | { readonly kind: "value" | "type" | "list"; readonly bindings?: readonly ExportBinding[] }
    | { readonly kind: "named"; readonly bindings: readonly Forward[] }
  );

export const dynamicImportKinds = ["import", "require"] as const;
export type DynamicImportKind = (typeof dynamicImportKinds)[number];

/** The graph only retains facts needed for analysis. No compiler handles escape the scan. */
export interface ModuleFacts {
  readonly file: string;
  readonly dependencies: readonly Dependency[];
  /** Resolved standalone loads, recorded only for registries that require them. */
  readonly sideEffectImports?: ReadonlySet<string>;
  readonly forwards: readonly Forward[];
  readonly declarations: ReadonlySet<string>;
  readonly aliases: readonly PublicAlias[];
  readonly computed: readonly (Location & { readonly kind: DynamicImportKind | null })[];
}

/** A scoped check keeps the complete dependency graph to follow incoming edges and cycles. */
export interface ProjectGraph {
  readonly sources: ReadonlyMap<string, Source>;
  readonly modules: ReadonlyMap<string, ModuleFacts>;
  readonly selected: ReadonlySet<string>;
}

type BoundaryCode =
  | "test_import"
  | "public_forward"
  | "public_type_alias"
  | "public_list"
  | "composition_import"
  | "package_boundary"
  | "unresolved_import"
  | "outside_project"
  | "dynamic_import"
  | "ambiguous_owner"
  | "policy";

/** Cycle diagnostics always contain a concrete path, target and execution phase. */
export type BoundaryIssue = Location & { readonly message: string } & (
    | {
        readonly code: "private_import";
        readonly target: string;
        readonly remedy: "use_contract" | "allow_wiring";
        readonly phase?: never;
        readonly route?: never;
      }
    | {
        readonly code: BoundaryCode;
        readonly target?: string;
        readonly phase?: never;
        readonly route?: never;
      }
    | {
        readonly code: "file_cycle" | "owner_cycle";
        readonly target: string;
        readonly phase: Phase;
        readonly route: readonly string[];
      }
  );

/** One state change, the effect it can trigger and the resulting write to the next state. */
export interface EffectStep {
  readonly state: string;
  readonly trigger: "dependency" | "every-render" | "fresh-dependency";
  readonly dependency?: string;
  readonly effect: Location & { readonly hook: "useEffect" | "useLayoutEffect" };
  readonly via: readonly (Location & {
    readonly name: string;
    readonly kind: "call" | "await" | "then" | "catch" | "finally";
  })[];
  readonly update: Location & {
    readonly setter: string;
    /** For dispatch(), the inline reducer that changes the previous state. */
    readonly reducer?: Location;
    readonly change: "increment" | "decrement" | "toggle" | "fresh" | "copy" | "async-result";
    readonly competing?: true;
  };
  readonly nextState: string;
}

export interface EffectCycle extends Location {
  readonly code: "effect_cycle";
  readonly ruleId: "react/effect-cycle";
  readonly component: string;
  /** The last nextState is the first state. All locations are project-relative. */
  readonly cycle: readonly EffectStep[];
  readonly message: string;
  readonly phase?: never;
  readonly route?: never;
  readonly target?: never;
}

/** A matching import rule can explain a failed boundary without losing the underlying evidence. */
export type Issue =
  | BoundaryIssue
  | (EffectCycle & { readonly confidence: "high" })
  | (Location & {
      readonly code: "restricted_path";
      readonly ruleId: string;
      readonly target: string;
      readonly traversal: Traversal;
      readonly phase?: never;
      readonly route: readonly string[];
      /** steps[i] describes the import from route[i] to route[i + 1]. */
      readonly steps: readonly Pick<
        Dependency,
        "line" | "column" | "specifier" | "phase" | "resolution" | "external"
      >[];
      readonly message: string;
    })
  | (Location & {
      readonly code:
        | "restricted_import"
        | "restricted_global"
        | "restricted_file"
        | "private_entry"
        | "missing_registration"
        | "source_path"
        | "lint_disable"
        | "max_parameters"
        | "named_options"
        | "restricted_jsx"
        | "explicit_members";
      readonly message: string;
      /** Named project rules retain their stable id alongside the engine code. */
      readonly ruleId?: string;
      readonly target?: string;
      readonly boundary?: BoundaryIssue;
      readonly phase?: never;
      readonly route?: never;
    });

/** Reviews stay visible even when the project accepts a manual check. */
export type Review = Location & { readonly message: string } & (
    | { readonly code: "max_parameters" | "named_options" }
    | (EffectCycle & { readonly confidence: "potential" })
    | { readonly code: "dynamic_import"; readonly kind: DynamicImportKind; readonly reason: string }
  );

/** Match this label in scripts. Messages are intended for developers. */
export type IssueCode = Issue["code"];

/** Diagnostic names shared by message policies and persisted reports. */
export const issueCodes = {
  private_import: "private_import",
  test_import: "test_import",
  public_forward: "public_forward",
  public_type_alias: "public_type_alias",
  public_list: "public_list",
  composition_import: "composition_import",
  package_boundary: "package_boundary",
  unresolved_import: "unresolved_import",
  outside_project: "outside_project",
  dynamic_import: "dynamic_import",
  ambiguous_owner: "ambiguous_owner",
  policy: "policy",
  file_cycle: "file_cycle",
  owner_cycle: "owner_cycle",
  restricted_import: "restricted_import",
  restricted_path: "restricted_path",
  restricted_global: "restricted_global",
  restricted_file: "restricted_file",
  private_entry: "private_entry",
  missing_registration: "missing_registration",
  source_path: "source_path",
  lint_disable: "lint_disable",
  max_parameters: "max_parameters",
  named_options: "named_options",
  restricted_jsx: "restricted_jsx",
  effect_cycle: "effect_cycle",
  explicit_members: "explicit_members",
} as const satisfies { [Code in IssueCode]: Code };

/** A source's role is computed once from the complete project, before narrowing the report. */
export interface Source {
  readonly file: string;
  readonly owner: string | null;
  readonly role: "entry" | "internal" | "test" | "support";
  /** The root package uses the empty path. A tooling container has no package. */
  readonly workspace: string | null;
  readonly composition: string | null;
  readonly usage: "production" | "tool";
}

/** A consumer may add a restriction to any import, including third-party packages. */
export interface ImportContext {
  readonly dependency: Dependency;
  readonly from: Source;
  readonly to: Source | null;
}

/** Public aliases affect diagnostics only. Both policies trace the same imports. */
export const publicTypeAliasPolicies = ["allow", "forbid"] as const;

/** These choices affect module diagnostics only. They cannot change visibility or grant import access. */
export interface ModuleConventions {
  /** Report a direct public type rename with "forbid". The starter allows these aliases. */
  readonly publicTypeAliases?: (typeof publicTypeAliasPolicies)[number];
  /** Allow unchanged named runtime exports at existing public entries. Every member must match. */
  readonly allowReexports?: readonly {
    /** An exact entry path or a selector such as files({ under: "src/drivers" }). */
    readonly entry: string | ((source: Source) => boolean);
    /** Exact project-relative path of the resolved source module. */
    readonly from: string;
    /** Original names that the entry may publish under those same names. */
    readonly members: readonly string[];
  }[];
  /** Keep a single computed call of this kind in the file visible for manual review. */
  readonly reviewDynamicImports?: readonly {
    readonly file: string;
    readonly kind: DynamicImportKind;
    /** Explain what to verify at runtime. The target stays unknown to the checker. */
    readonly reason: string;
  }[];
}

/** Extra directories retain the standard layout. Use only to replace it for a custom project. */
export type Directories = readonly string[] | { readonly only: readonly string[] };

/** Choose project conventions without changing the graph or the import resolver. */
export interface Conventions {
  /** Treat the root as a package by default, including in repositories with nested workspaces. */
  readonly rootWorkspace?: "package" | "container";
  /** Each direct child is a feature. For app/areas/cart, add "app/areas". */
  readonly featuresIn?: Directories;
  /** Replace the public file convention (contract.ts and *.public.ts) and its nested feature markers. */
  readonly isPublicFile?: (file: string) => boolean;
  /** Replace the test convention. Tests are resolvable but never scanned as implementations. */
  readonly isTestFile?: (file: string) => boolean;
  /** Return a stable owner identifier, or null for a shared file outside any feature. */
  readonly owner?: (file: string, inferred: string | null) => string | null;
  /** Where startup code may assemble services. Each private import still needs approval in allowWiring. */
  readonly wireServicesIn?: Directories;
  /** Identify non-product tooling allowed to read test fixtures. */
  readonly isTool?: (file: string) => boolean;
  /** Authorize specific assembly imports. This never skips package or test boundaries. */
  readonly allowWiring?: (context: ImportContext) => boolean;
  /** Return a diagnostic message or null. Built-in checks still run. */
  readonly restrict?: (context: ImportContext) => string | null;
}

/** A concrete cyclic dependency, independent of the path chosen to explain that cycle. */
export interface CyclicImport extends Location {
  readonly code: "file_cycle" | "owner_cycle";
  readonly start: string;
  readonly end: string;
  readonly target: string;
  readonly phase: Phase;
  readonly via?: readonly string[];
}

/** Optional facts for whole-project comparisons. These never change the diagnostics. */
export interface Evidence {
  /** Files on which each source check runs, including files with no violations. */
  readonly coding?: Record<
    | "kebabCasePaths"
    | "noLintDisable"
    | "maxParameters"
    | "namedOptions"
    | "explicitMembers"
    | "effectCycles"
    | "noJsx",
    number
  >;
  /** Track comments matching noLintDisable outside its scope without retaining their text. */
  readonly discovery?: { uncheckedLint: number; firstUnchecked: Location | null };
  readonly cycles: CyclicImport[];
  readonly imports: Map<Issue, Dependency>;
  /** Resolved-package rules keep separate baseline identities behind a shared diagnostic. */
  readonly packages?: {
    readonly rules: Set<string>;
    readonly inlineTypes: Map<Issue, Dependency>;
  };
  readonly aliases: Map<Issue, readonly ExportBinding[]>;
  readonly outputs: Map<Dependency, string>;
  readonly restricted: Map<
    Dependency,
    readonly {
      readonly selection: Selection;
      readonly issue: Exclude<Issue, { code: "file_cycle" | "owner_cycle" | "restricted_path" }>;
    }[]
  >;
  readonly subjects: Map<string, string>;
}

/** Local exports retain the same identity when a neighboring re-export is removed. */
export function getPublicListIssue({ file, line, column }: Location) {
  return {
    file,
    line,
    column,
    code: "public_list" as const,
    message: "Export each public declaration at its definition.",
  };
}

/** Join a finding to compiler facts within one scan, before discarding positions. */
export function getSiteKey({ file, line, column }: Location) {
  return JSON.stringify([file, line, column]);
}

/** Associate different syntax checks at the same token with their own semantic subjects. */
export function getSubjectKey(site: Location, code: IssueCode) {
  return JSON.stringify([getSiteKey(site), code]);
}

/** Files and edges are available for additional checks in the host. */
export interface Report {
  readonly selected: readonly string[];
  readonly sources: readonly Source[];
  readonly dependencies: readonly Dependency[];
  readonly issues: readonly Issue[];
  readonly reviews: readonly Review[];
}
