import type * as fileSystem from "node:fs";
import type * as ts from "typescript/ast";
import type { Checker } from "typescript/sync";
import * as z from "zod";

import type { Dependency, Location, Phase, Selection, Source } from "../model/contract.public.ts";
import type { ValueLookup } from "./symbols.ts";

export const PatternsSchema = z.array(z.string());

/** Keep the rest of the manifest intact when presenting its runtime conditions to the compiler. */
export const ManifestSchema = z.looseObject({
  name: z.string().optional(),
  exports: z.json().optional(),
  imports: z.json().optional(),
  workspaces: z.union([PatternsSchema, z.object({ packages: PatternsSchema })]).optional(),
});

/** Only the composition entry chooses the filesystem and working directory. */
export interface ProjectServiceDependencies {
  readonly fileSystem: Pick<
    typeof fileSystem,
    "existsSync" | "readFileSync" | "readdirSync" | "realpathSync" | "statSync"
  >;
}

/** Discovery accepts a complete source inventory or scans the root. */
export type ProjectInput = {
  readonly root: string;
  readonly files?: readonly string[];
  readonly include?: (file: string) => boolean;
  readonly pathsOnly?: (file: string) => boolean;
  readonly importsOnly?: (file: string) => boolean;
  readonly scope?: readonly string[];
  readonly signal?: AbortSignal;
  readonly treatRootAsPackage?: boolean;
  readonly workspaces?: readonly string[];
};

/** A named package in the project, even when it has no public exports. */
export interface Workspace {
  readonly directory: string;
  readonly hasExports: boolean;
}

/** All compiler paths are absolute. Facts leaving the adapter use project-relative paths. */
export interface Project {
  readonly root: string;
  readonly files: readonly string[];
  readonly scope: readonly string[];
  readonly packages: ReadonlyMap<string, Workspace>;
  readonly workspaces: ReadonlySet<string>;
  readonly runtimeManifests: readonly (readonly [string, string])[];
  readonly getConfig: (file: string) => string | null;
  readonly getCanonicalPath: (file: string) => string;
  readonly isFile: (file: string) => boolean;
}

/** The import and selected member behind a local name. */
export interface Origin {
  readonly dependency: Dependency;
  readonly member: Selection;
}

/** A literal import and the compiler conditions required at this use site. */
export interface ImportRequest {
  readonly literal: ts.StringLiteralLikeNode;
  readonly phase: Phase;
  readonly mode: "module" | "require" | "import";
}

/** A mixed import can use different type and runtime exports at the same site. */
export type ResolvePhase = (phase: Phase) => Pick<Dependency, "target" | "resolution">;

/** Resolve each import against the configuration of its own file. */
export interface ModuleInput {
  readonly region?: Dependency["region"];
  /** References outside the script that owns a component binding. */
  readonly componentReads?: (
    name: string,
    usage?: "namespace",
  ) => ReadonlySet<string | null> | undefined;
  readonly inheritedRequire?: boolean;
  readonly sources: ReadonlyMap<string, Source>;
  readonly file: string;
  readonly source: ts.SourceFile;
  readonly checker: Checker;
  readonly valueSymbols: ValueLookup;

  readonly resolve: (requests: readonly ImportRequest[]) => readonly ResolvePhase[];
}

/** Syntax information belonging to one file. Discard it after collecting facts. */
export interface ExportsInput {
  readonly source: ts.SourceFile;
  readonly bindings: ReadonlyMap<string, Origin>;
  readonly edges: ReadonlyMap<ts.Node, Dependency>;
  readonly locate: (node: ts.Node) => Location;
}
