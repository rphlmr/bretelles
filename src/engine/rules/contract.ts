import type {
  Conventions,
  Dependency,
  EffectStep,
  ImportContext,
  Location,
  ModuleConventions,
  ModuleFacts,
  Phase,
  Source,
  Traversal,
} from "../model/contract.ts";

type SourceFilter = (source: Source) => boolean;

/** Anonymous checks in a native policy do not need an id. */
interface Identified {
  readonly ruleId?: string;
}

/** Match resolved files, external packages or a combination of importer and target. */
interface ImportMatch extends Identified {
  readonly from?: SourceFilter;
  readonly target: string | ((context: ImportContext) => boolean);
  /** Match the original exported name, even if the importer renames it. */
  readonly members?: readonly string[];
  /** Match protected names on any runtime statement, including inline type specifiers. */
  readonly includeInlineTypes?: boolean;
}

/** Match both the written module and the resolved path, including the final hop of a route. */
export function matchesTarget(target: ImportMatch["target"], context: ImportContext) {
  const { dependency } = context;
  return typeof target === "string"
    ? target === dependency.target || target === dependency.specifier
    : target(context);
}

/** The first matching import rule explains why this dependency is forbidden. */
export interface ImportRule extends ImportMatch {
  /** With members, match the phase of each member. Otherwise match the whole import. */
  readonly phase?: Phase;
  readonly message: string | ((context: ImportContext) => string);
}

/** Match the origin once and the terminal import in its own context. Never infer value flow. */
export interface ReachableImportRule {
  readonly ruleId: string;
  readonly from: SourceFilter;
  readonly target: ImportMatch["target"];
  readonly traversal: Traversal;
  readonly message: string;
  readonly members?: never;
  readonly phase?: never;
}

/** Require a runtime import of each matching declaration file in a central registry. */
export interface RegistryRule extends ImportMatch {
  readonly registry: string;
  /** Require a standalone top-level load, including an awaited dynamic import. */
  readonly registryImport?: "side-effect";
  /** Skip a deliberately optional registry only when its implementation is absent from the complete graph. */
  readonly when?: "registry-exists";
  readonly message?: string;
}

/** Global names are relative to the runtime host, for example "fetch" or "navigator.sendBeacon". */
export interface GlobalRule extends Identified {
  readonly from?: SourceFilter;
  /** Use a list for exact paths or a predicate for a family of top-level names. */
  readonly names: readonly string[] | ((name: string) => boolean);
  readonly message?: string | ((name: string) => string);
}

/** Reject the selected implementation files or just their public entries. */
export interface FileRule extends Identified {
  readonly from: SourceFilter;
  readonly message: string;
}

/** Optional rules run alongside the core ownership and cycle checks. */
export interface Rules {
  readonly kebabCase?: boolean | "strict" | SourceFilter;
  readonly noLintDisable?: boolean;
  /** Set false to disable a preset limit. Zero permits no positional parameters. */
  readonly maxParameters?: number | false;
  /** Detect optional positional inputs in TypeScript signatures. */
  readonly namedOptions?: boolean;
  /** Select sources in which JSX expressions are forbidden. */
  readonly noJsx?: SourceFilter;
  /** Check React effects for feedback into local state. */
  readonly effectCycles?: SourceFilter;
  /** Include function types in these interfaces in the non-blocking review list. */
  readonly reviewInterface?: (name: string, kind: Signature["kind"]) => boolean;
  /** Computed marker names that identify objects requiring explicit, lower camel case members. */
  readonly explicitMembers?: readonly string[];
  readonly forbiddenFiles?: readonly FileRule[];
  readonly privateEntries?: readonly FileRule[];
  readonly globals?: readonly GlobalRule[];
  readonly imports?: readonly ImportRule[];
  readonly reachableImports?: readonly ReachableImportRule[];
  readonly registries?: readonly RegistryRule[];
}

/** One policy for both syntax collection and analysis. File-specific settings never partition the graph. */
export interface Policy extends Omit<Conventions, "restrict"> {
  readonly moduleChecks: ModuleConventions;
  readonly rulesFor: (file: string) => Rules | undefined;
  readonly registries: Rules["registries"];
  readonly reachableImports: Rules["reachableImports"];
  readonly restrictions: readonly NonNullable<Conventions["restrict"]>[];
}

/** Only collect syntax that the selected checks can consume. */
export interface SyntaxRequest {
  readonly globalKey: ((key: string) => boolean) | null;
  readonly markers: readonly string[];
  readonly maxParameters: number | undefined;
  readonly namedOptions: boolean;
  readonly noJsx: boolean;
  readonly effectCycles: boolean;
  readonly comments: boolean;
}

/** Compiler-independent facts about a signature with positional arguments. */
export interface Signature extends Location {
  readonly name: string;
  readonly count: number;
  readonly optionalParameter: string | null;
  readonly interfaceName: string | null;
  readonly kind: "function-type" | "method" | "call" | "construct";
  readonly context: "callback" | "decorated" | "descriptor" | "annotated" | "local";
  readonly options: {
    readonly constructorName: string;
    readonly module: string | null;
    readonly argument: number;
    readonly property: string;
  } | null;
}

export interface StateWrite extends Pick<EffectStep, "update" | "via" | "nextState"> {
  /** A copy or arithmetic change only propagates changes to its actual operand. */
  readonly input?: string;
}

export function isDeferred({ kind }: EffectStep["via"][number]) {
  return kind !== "call";
}

export interface Effect {
  readonly origin: Dependency;
  readonly member: string;
  readonly site: EffectStep["effect"];
  readonly inputs: ReadonlySet<string>;
  readonly fresh: string | undefined;
  readonly everyRender: boolean;
  readonly writes: readonly StateWrite[];
  /** Synchronously targeted states, including replacements that can bail out. */
  readonly written: ReadonlySet<string>;
}

export interface EffectGraph {
  readonly component: string;
  readonly effects: readonly Effect[];
}

/** No compiler nodes, source text or symbol tables survive the scan. */
export interface SyntaxFacts {
  /** Present only when this file was checked for JSX. */
  readonly jsx?: readonly Location[];
  readonly effectCycles?: readonly EffectGraph[];
  readonly globals: readonly (Location & { readonly name: string })[];
  readonly comments: readonly Location[];
  readonly signatures: readonly Signature[];
  readonly fields: readonly (Location & { readonly name: string | null })[];
}

/** The default graph carries no extra syntax facts. */
export interface CheckedModule extends ModuleFacts {
  readonly syntax?: SyntaxFacts;
}
