import type { Location } from "../engine/model/contract.public.ts";
import type { PluginProject, ImportRequest } from "./modules.public.ts";

/** Minimal ESLint-compatible AST surface. Nodes are used only during the native visit. */
export interface SyntaxNode {
  readonly type: string;
  readonly loc?: { readonly start: Position } | null | undefined;
  readonly parent?: SyntaxNode | null | undefined;
  readonly value?: unknown;
  readonly name?: string | SyntaxNode;
  /** ObjectExpression fields and Property keys are supplied by the native parser. */
  readonly properties?: readonly SyntaxNode[];
  readonly key?: SyntaxNode;
  readonly computed?: boolean;
  readonly static?: boolean;
  readonly method?: boolean;
  readonly source?: SyntaxNode | null | undefined;
  readonly importKind?: string;
  readonly imported?: SyntaxNode;
  readonly exportKind?: string;
  readonly specifiers?: readonly SyntaxNode[];
  readonly attributes?: readonly SyntaxNode[] | null | undefined;
  readonly options?: SyntaxNode | null | undefined;
  readonly exported?: SyntaxNode | null;
  readonly argument?: SyntaxNode | null | undefined;
  readonly literal?: SyntaxNode;
  readonly callee?: SyntaxNode;
  readonly arguments?: readonly SyntaxNode[];
  readonly object?: SyntaxNode;
  readonly property?: SyntaxNode;
  readonly left?: SyntaxNode;
  readonly operator?: string;
  readonly elements?: readonly (SyntaxNode | null)[];
  readonly id?: SyntaxNode | null | undefined;
  readonly init?: SyntaxNode | null | undefined;
  readonly kind?: string;
  readonly generator?: boolean | undefined;
  readonly moduleReference?: SyntaxNode & { readonly expression?: SyntaxNode };
  readonly expression?: SyntaxNode | boolean;
  readonly expressions?: readonly SyntaxNode[];
  readonly quasis?: readonly { readonly value: { readonly cooked?: string | null | undefined } }[];
}

export interface Scope {
  readonly upper: Scope | null;
  readonly set: ReadonlyMap<
    string,
    {
      readonly defs: readonly {
        readonly type: string;
        readonly node: SyntaxNode;
        readonly parent?: SyntaxNode | null | undefined;
      }[];
    }
  >;
  readonly through?: readonly {
    readonly identifier: SyntaxNode;
    readonly resolved: object | null;
    readonly isTypeReference?: boolean;
    isRead(): boolean;
  }[];
}

/** Native issue location, with one-based lines and zero-based columns. */
export interface Position {
  readonly line: number;
  readonly column: number;
}

/** The parts of RuleContext used by portable helpers. The linter owns the supplied object. */
export interface NativeContext<Node extends SyntaxNode = SyntaxNode> {
  /** Native rule ID, including any alias chosen by the host. */
  readonly id?: string;
  readonly filename: string;
  /** Actual document when a processor provides one or more virtual files. */
  readonly physicalFilename?: string;
  readonly settings?: unknown;
  readonly cwd: string;
  readonly sourceCode: object & { readonly text?: string; getScope?(node: Node): Scope };
  // Infer the host's AST from getScope. A report may accept any ranged object.
  report(
    diagnostic: { message: string } & (
      | { node: NoInfer<Node> }
      | { loc: { start: Position; end: Position } }
    ),
  ): void;
}

/** ESLint visitor keys and their native callbacks. */
export type Visitors<Node extends SyntaxNode = SyntaxNode> = Record<string, (node: Node) => void>;

/** Additional native reporters for a selection. Return undefined when any file could report. */
export type RelatedFiles =
  | readonly string[]
  | ((project: PluginProject) => (Iterable<string, void> & object) | undefined);

/** A helper registers listeners when the native linter activates its rule. */
export type RuleFactory = (context: NativeContext, file: PluginFile) => Visitors;

// The host supplies the exact context, visitors, schema and fix types.
// The host owns the rule lifecycle, including the createOnce hook.
type NativeFactory = (...args: never[]) => unknown;
export type HostRule = { readonly create: NativeFactory } | { readonly createOnce: NativeFactory };

/** One project guideline and the rule that enforces it. */
export interface PluginRule<Name extends string = string> {
  /** Short rule key within the plugin. */
  readonly name: Name;
  /** How to fix the violation in this project. */
  readonly guideline: string;
  /** All possible off-scope reporters. Use [] for a custom visitor that only reports on selected files. */
  readonly relatedFiles?: RelatedFiles;
  /** A Bretelles helper or a complete native rule, including its metadata and hooks. */
  readonly rule: RuleFactory | HostRule;
}

/** A plugin entry backed by a Bretelles helper. */
export interface HelperRule<Name extends string = string> extends PluginRule<Name> {
  readonly rule: RuleFactory;
}

/** Lazy, read-only view of the current native lint session. */
export interface PluginFile {
  /** Identity for weak caches. Changes on reset, independently of the project provider. */
  readonly session: object;
  /** Root-relative POSIX path. */
  readonly file: string;
  /** Data shared by all rules in this plugin, loaded only when requested. */
  readonly project: PluginProject;
  /** True when a shared index is restricted to a selection of files. */
  readonly focused: boolean;
  /** Resolve from the project's aliases and package maps. */
  resolve(request: ImportRequest): string | undefined;
}

/** A precise report from a cross-file rule. */
export interface ProjectIssue {
  /** A source location with one-based lines and columns. */
  readonly at: Location;
  /** Related source or declaration that connects the issue to the selection. */
  readonly related?: string | Location | undefined;
  /** Additional advice for this occurrence, appended after the static guideline by Bretelles. */
  readonly guideline?: string;
  /** The observed violation, independent of the rule's guideline. */
  readonly message: string;
}

/** Inputs shared by a project query, independent of which file the linter visits first. */
export interface ProjectContext {
  /** Files, selected paths and module facts for the current run. */
  readonly project: PluginProject;
}
