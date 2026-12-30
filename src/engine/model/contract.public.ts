import type { ComponentLayout, ComponentRegion } from "../../formats/positions.public.ts";

/** A source location relative to the project root. Lines and UTF-16 columns start at one. */
export interface Location {
  /** Source path from the project root using forward slashes. */
  readonly file: string;
  /** One-based line number. */
  readonly line: number;
  /** One-based column measured in UTF-16 code units. */
  readonly column: number;
}

/** Runtime edges include empty imports and inline type specifiers that can leave a side effect. */
export type Phase = "runtime" | "type";

/** A member requested from a module. A null name means the whole namespace escapes. */
export interface Selection {
  /** Requested name before aliasing, or null for a whole namespace or an unknown selection. */
  readonly name: string | null;
  /** Per-member phase. An inline type selection may belong to a runtime import. */
  readonly phase: Phase;
}

/** Facts about an import before applying the project's boundary rules. */
export interface Dependency extends Location {
  /** Script or template that introduced this dependency, when the source is a component. */
  readonly region?: ComponentRegion;
  /** Syntax that introduced the edge, including dynamic imports and re-exports. */
  readonly kind:
    | "import"
    | "export"
    | "export-all"
    | "namespace-export"
    | "dynamic"
    | "require"
    | "import-equals"
    | "type";
  /** True when a static declaration has no namespace, default or opaque selection. */
  readonly namedOnly: boolean;
  /** Module specifier as written, before path aliases and package exports are resolved. */
  readonly specifier: string;
  /** Opening quote or backtick of the module specifier. Available from readProject. */
  readonly specifierAt?: Location;
  /** Explicit TypeScript resolution-mode attribute, if present. */
  readonly resolutionMode?: "import" | "require";
  /** Resolved root-relative path, or null when no indexed target is known. */
  readonly target: string | null;
  /** How Bretelles classified the import. Check this before assuming a missing target is external. */
  readonly resolution:
    | "source"
    | "package_export"
    | "external"
    | "missing"
    | "outside"
    | "undeclared"
    | "asset";
  /** Phase of the whole statement. Inspect `selections` for individual type imports. */
  readonly phase: Phase;
  /** Members requested by this edge, preserving individual type and runtime phases. */
  readonly selections: readonly Selection[];
}

// A workspace's exports decide whether a path is public. A known private file still
// has callers. Require inventory evidence before treating an undeclared path as local.
export function localTarget(
  project: { readonly sources?: ReadonlyMap<string, Source> },
  edge: Dependency,
) {
  const { target, resolution } = edge;

  if (!target) return;

  if (resolution === "source" || resolution === "package_export") return target;

  return resolution === "undeclared" && project.sources?.has(target) ? target : undefined;
}

/** An exported name in a specific project file, independent of local import aliases. */
export type Binding = { readonly file: string; readonly name: string };
/** Compare a resolved binding to a known file and exported name, even if the importer used an alias. */
export function sameBinding(left: Binding | null, right: Binding) {
  return left?.file === right.file && left.name === right.name;
}

/** Statically observed initializer. Computed or unsupported expressions have kind `unknown`. */
export type Value = Location &
  (
    | { readonly kind: "reference"; readonly binding: Binding }
    | { readonly kind: "call"; readonly callee: Binding | null }
    | { readonly kind: "array"; readonly items: readonly Value[] }
    | { readonly kind: "object"; readonly properties: ReadonlyMap<string, Value> }
    | { readonly kind: "unknown" }
  );
/** Exported binding paired with its initializer and declaration location. */
export type ExportedValue = Location & Binding & { readonly value: Value };

/** A named or wildcard export that refers to a binding in another module. */
export interface Forward {
  /** The import or re-export providing the forwarded binding. */
  readonly dependency: Dependency;
  /** Name exposed to this module's consumers, or null for a wildcard. */
  readonly exported: string | null;
  /** Selection requested from the module supplying the value or type. */
  readonly member: Selection;
}

/** A list is eligible only when every item directly names an imported binding. */
export type PublicAlias = Location &
  (
    | { readonly kind: "value" | "type" | "list"; readonly bindings?: readonly Forward[] }
    | { readonly kind: "named"; readonly bindings: readonly Forward[] }
  );

export const dynamicImportKinds = ["import", "require"] as const;
/** Syntax used to load a module dynamically. */
export type DynamicImportKind = (typeof dynamicImportKinds)[number];

/** A declared or inline signature. Check its callback and annotation context before enforcing parameter style. */
export interface Signature extends Location {
  /** Declared or surrounding name when available. Anonymous functions may be labeled `callback`. */
  readonly name: string;
  /** Number of parameter declarations, excluding the TypeScript `this` parameter. */
  readonly count: number;
  /** Simple type reference names in parameter order. A null entry means no simple reference was written. */
  readonly parameterTypes: readonly (string | null)[];
  /** Enclosing interface for a function type, if any. */
  readonly interfaceName: string | null;
  /** True for a TypeScript function type, including type aliases. */
  readonly functionType: boolean;
  /** Syntactic callback position. Check the caller to confirm whether the signature is externally imposed. */
  readonly callback: boolean;
  /** True if at least one parameter has a decorator. */
  readonly decorated: boolean;
  /** Type annotation on the surrounding declaration, when present. */
  readonly annotation: {
    readonly kind: "query" | "indexed" | "reference" | "other";
    readonly name: string | null;
    /** Whether the first generic type argument is an indexed access such as `Endpoints["open"]`. */
    readonly indexedArgument: boolean;
  } | null;
  /** Constructor and property context for callbacks passed inside an options object. */
  readonly options: {
    readonly constructorName: string;
    /** Original import specifier of the constructor, or null when no import was found. */
    readonly module: string | null;
    /** Zero-based position of the options object in the constructor call. */
    readonly argument: number;
    readonly property: string;
  } | null;
}

/** A literal field. A spread or a computed name may hide its final key. */
export interface ObjectField extends Location {
  /** Property text when syntactically known. A computed key can still have a different runtime name. */
  readonly name: string | null;
  /** True when the key is written as an identifier, including inside brackets. */
  readonly identifier: boolean;
  /** True when the property name uses bracket syntax, such as `[field]`. */
  readonly computed: boolean;
  /** Shape of the field before interpreting any spreads or computed keys. */
  readonly kind: "property" | "shorthand" | "spread" | "method" | "accessor";
}

/** Object expression and its fields in source order. */
export interface ObjectLiteral extends Location {
  /** Properties in source order. Inspect spreads explicitly when checking a complete registry. */
  readonly fields: readonly ObjectField[];
}

/** Source comment and its location, independent of string contents. */
export interface Comment extends Location {
  /** Distinguishes line comments from delimited blocks, including JSDoc. */
  readonly kind: "block" | "line";
  /** Comment contents without the delimiters. Whitespace is preserved. */
  readonly text: string;
}

/** Declaration, local binding or read of an identifier or property path. */
export interface GlobalAccess extends Location {
  /** The global was read via a local alias or a destructuring binding. Absent for direct access. */
  readonly indirect?: true;
  /** How the global appears. Use `read` to distinguish a use from a declaration. */
  readonly kind: "declaration" | "binding" | "read";
  /** Statically known path segments, for example `["window", "bridge", "send"]`. */
  readonly path: readonly string[];
}

/** A top-level variable initialized with a method chain. Kept separately from exported values. */
export interface MethodChain extends Location {
  /** Variable name as declared in this module. */
  readonly name: string;
  /** Direct method calls in evaluation order. Only a sole, statically identifiable argument has a binding. */
  readonly calls: readonly (Location & {
    readonly method: string;
    readonly argument: Binding | null;
  })[];
}

/** A directly declared named runtime export. Default exports and forwards are omitted. */
export interface DirectExport extends Location {
  /** Original exported name before import aliases. */
  readonly name: string;
  /** A reference inside the declaring file keeps the implementation in local use. */
  readonly usedLocally: boolean;
}

/** The graph only retains facts needed for analysis. No compiler handles escape the scan. */
export interface ModuleFacts {
  /** @internal Coordinates used to translate native processor visits. */
  readonly component?: ComponentLayout;
  /** Named runtime declarations with their location and local usage. */
  readonly directExports: readonly DirectExport[];
  /** Functions, methods, constructors and function types. Check the caller before changing a callback's parameters. */
  readonly signatures: readonly Signature[];
  /** Global declarations, destructured bindings and reads after checking for local shadows. */
  readonly globals: readonly GlobalAccess[];
  /** Parsed comments with locations. Strings that resemble directives are excluded. */
  readonly comments: readonly Comment[];
  /** Object literals with syntactic keys, including spreads and computed names. */
  readonly objects: readonly ObjectLiteral[];
  /** Top-level fluent calls, including local variables in non-exported registries. */
  readonly chains: readonly MethodChain[];
  /** Directly exported variable initializers that can be inspected without evaluating the module. */
  readonly values: readonly ExportedValue[];
  /** Project-relative path, also the key in `project.modules`. */
  readonly file: string;
  /** Import and re-export edges originating in this file. Includes type-only edges. */
  readonly dependencies: readonly Dependency[];
  /** Exported bindings traced to another module. Use to follow named re-exports. */
  readonly forwards: readonly Forward[];
  /** Names declared as exports by this module, including explicitly forwarded names. */
  readonly declarations: ReadonlySet<string>;
  /** Exports that reuse imported bindings. Inspect the kind to distinguish runtime and type aliases. */
  readonly aliases: readonly PublicAlias[];
  /** Module references with no literal specifier. These have no resolved dependency edge. */
  readonly computed: readonly (Location & { readonly kind: DynamicImportKind | null })[];
}

/** Only import, forwarding and declaration facts are required to build a dependency graph. */
export interface GraphInput {
  /** All modules taking part in the graph, including those outside the selection. */
  readonly modules: ReadonlyMap<
    string,
    Pick<ModuleFacts, "dependencies" | "forwards" | "declarations">
  >;
  /** Restrict witnesses to cycles touching one of these paths. */
  readonly selected: ReadonlySet<string>;
}

/** A scoped check keeps the complete dependency graph to follow incoming edges and cycles. */
export interface ProjectGraph {
  /** Absolute project directory after resolving symbolic links. */
  readonly root: string;
  /** All indexed sources, including import targets excluded by the analysis globs. */
  readonly sources: ReadonlyMap<string, Source>;
  /** Parsed facts for every analyzed file, including those outside a focused check. */
  readonly modules: ReadonlyMap<string, ModuleFacts>;
  /** Extra edges from sources.importsOnly. They stay outside normal import checks and cycle detection. */
  readonly additionalImports: readonly Dependency[];
  /** Analyzed paths requested for this check. Use this set to limit file-local rules. */
  readonly selected: ReadonlySet<string>;
}

/** An indexed file and its workspace ownership before applying a focused scope. */
export interface Source {
  /** Project-relative path, also the key in `project.sources`. */
  readonly file: string;
  /** Workspace directory, `""` for the root package, or `null` for a file outside any package. */
  readonly workspace: string | null;
  /** False for files retained only as import targets or as importsOnly callers. */
  readonly analyzed: boolean;
  /** True when only dependencies are collected, without making this file a rule target. */
  readonly importsOnly?: boolean;
  /** True when only the name is indexed. No contents are passed to the TypeScript parser. */
  readonly pathOnly?: boolean;
}
