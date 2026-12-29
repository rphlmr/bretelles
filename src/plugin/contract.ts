import type { Location } from "../engine/model/contract.public.ts";
import type { PluginProject, ImportRequest } from "./modules.public.ts";

/** Minimal ESLint-compatible AST surface. Nodes are used only during the native visit. */
export interface SyntaxNode {
  readonly type: string;
  readonly value?: unknown;
  readonly name?: string;
  /** ObjectExpression fields and Property keys are supplied by the native parser. */
  readonly properties?: readonly SyntaxNode[];
  readonly key?: SyntaxNode;
  readonly computed?: boolean;
  readonly method?: boolean;
  readonly source?: SyntaxNode;
  readonly importKind?: string;
  readonly exportKind?: string;
  readonly specifiers?: readonly SyntaxNode[];
  readonly exported?: SyntaxNode | null;
  readonly argument?: SyntaxNode;
  readonly literal?: SyntaxNode;
  readonly callee?: SyntaxNode;
  readonly arguments?: readonly SyntaxNode[];
  readonly moduleReference?: SyntaxNode;
  readonly expression?: SyntaxNode;
  readonly expressions?: readonly SyntaxNode[];
  readonly quasis?: readonly { readonly value: { readonly cooked?: string | null } }[];
}

interface Scope {
  readonly upper: Scope | null;
  readonly set: ReadonlyMap<string, { readonly defs: readonly unknown[] }>;
}

/** Native issue location, with one-based lines and zero-based columns. */
export interface Position {
  readonly line: number;
  readonly column: number;
}

/** The parts of RuleContext used by portable helpers. The linter owns the supplied object. */
export interface NativeContext {
  readonly filename: string;
  readonly cwd: string;
  readonly sourceCode: object & { getScope?(node: SyntaxNode): Scope };
  report(
    diagnostic: { message: string } & (
      | { node: SyntaxNode }
      | { loc: { start: Position; end: Position } }
    ),
  ): void;
}

/** ESLint visitor keys and their native callbacks. */
export type Visitors = Record<string, (node: SyntaxNode) => void>;

/** Additional native reporters for a selection. Return undefined when any file could report. */
export type RelatedFiles =
  | readonly string[]
  | ((project: PluginProject) => (Iterable<string, void> & object) | undefined);

/** Rule metadata and a factory that registers native listeners. */
export interface PluginRule<Name extends string = string> {
  /** Short rule key within the plugin. */
  readonly name: Name;
  /** How to fix the violation in this project. */
  readonly guideline: string;
  /** All possible off-scope reporters. Use [] for a custom visitor that only reports on selected files. */
  readonly relatedFiles?: RelatedFiles;
  /** Registers listeners when the native linter activates this rule. */
  readonly create: (context: NativeContext, file: PluginFile) => Visitors;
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
