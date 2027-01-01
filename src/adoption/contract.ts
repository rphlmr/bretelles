import { z } from "zod";

import type {
  Dependency,
  Evidence,
  Issue,
  Location,
  Report,
  Source,
} from "../engine/model/contract.ts";
import { issueCodes, traversalModes } from "../engine/model/contract.ts";

const PathSchema = z.string().min(1);
const PhaseSchema = z.enum(["runtime", "type"]);
const CodeSchema = z.enum(issueCodes);
const ImportSchema = z
  .strictObject({
    specifier: z.string(),
    phase: PhaseSchema,
    target: PathSchema.exactOptional(),
    package: z.string().min(1).exactOptional(),
    members: z
      .array(z.tuple([z.string().nullable(), PhaseSchema]).readonly())
      .readonly()
      .exactOptional(),
  })
  .readonly();

const FindingSchema = z
  .strictObject({
    code: z.union([
      CodeSchema.exclude(["file_cycle", "owner_cycle", "restricted_path"]),
      z.literal("generated_import"),
    ]),
    file: PathSchema,
    ruleId: z.string().min(1).exactOptional(),
    target: PathSchema.exactOptional(),
    dependency: ImportSchema.exactOptional(),
    boundary: z.union([CodeSchema, z.literal("generated_import")]).exactOptional(),
    remedy: z.enum(["allow_wiring", "use_contract"]).exactOptional(),
    subject: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .exactOptional(),
  })
  .readonly();

const FileCycleSchema = z.strictObject({
  code: z.literal("file_cycle"),
  file: PathSchema,
  target: PathSchema,
  phase: PhaseSchema,
});

const OwnerCycleSchema = FileCycleSchema.extend({
  code: z.literal("owner_cycle"),
  from: PathSchema,
  to: PathSchema,
  via: z.array(PathSchema).readonly().exactOptional(),
});

// A change of witness alone neither grants nor retires a path allowance.
const ReachablePathSchema = z.strictObject({
  code: z.literal("restricted_path"),
  file: PathSchema,
  ruleId: z.string().regex(/\S/),
  target: PathSchema,
  traversal: z.enum(traversalModes),
  external: z.boolean(),
});

const EntrySchema = z.union([
  ReachablePathSchema.readonly(),
  FileCycleSchema.readonly(),
  OwnerCycleSchema.readonly(),
  FindingSchema,
]);

/** One versioned, reviewable multiset. Duplicate entries represent distinct occurrences. */
export const BaselineSchema = z
  .strictObject({
    version: z.literal(1),
    entries: z.array(EntrySchema).readonly(),
  })
  .readonly();

/** Stable identities only. A baseline never contains diagnostic messages, positions or source snippets. */
export type Baseline = z.output<typeof BaselineSchema>;

/** One diagnostic or one import that participates in a file or owner cycle. */
export type Entry = Baseline["entries"][number];

/** Source locations belong to the current scan, never the saved reference. */
export interface Observation extends Location {
  readonly entry: Entry;
  readonly issue?: Issue;
  /** A reported import or export name for the current CLI. Never serialized as a display label. */
  readonly binding?: string;
}

/** One potential change and the places to inspect before adopting it. */
export interface Priority {
  readonly code: Entry["code"];
  readonly subject: string;
  readonly ruleId?: string;
  readonly count: number;
  readonly files: readonly string[];
  readonly example: Location;
  readonly advice: string;
}

/** The layout the active policy actually assigned, including shared files. */
export interface Area {
  readonly workspace: string | null;
  readonly owner: string | null;
  readonly files: number;
  readonly entries: readonly string[];
  readonly imports: number;
  readonly dependencies: readonly string[];
}

/** Candidate entry points grouped by both workspace and owner, independent of rule registration. */
export interface RuntimeGroup {
  readonly workspace: string | null;
  readonly owner: string;
  readonly clients: readonly string[];
  readonly servers: readonly string[];
}

/** A question to test against the project. Examples describe the scan and never grant access. */
export type Decision = {
  readonly question: string;
  readonly check: string;
} & (
  | {
      readonly topic: "ownership";
      readonly source: Source;
      readonly consumer: string | null;
      readonly remedy: Extract<Issue, { code: "private_import" }>["remedy"] | null;
    }
  | {
      readonly topic: "resolution";
      readonly dependency: Pick<Dependency, "file" | "line" | "column" | "specifier" | "phase"> & {
        readonly resolution: "source" | "package_export";
        readonly target: string;
      };
    }
  | {
      readonly topic: "runtime";
      /** These names share an owner. There need not be an import between the files. */
      readonly client: string;
      readonly server: string;
      readonly owner: string;
      /** All groups matching the naming convention, including the example above. */
      readonly groups: readonly RuntimeGroup[];
    }
  | {
      readonly topic: "lint";
      /** Comments matched by the checker's noLintDisable pattern, including repeated matches. */
      readonly directives: number;
      readonly unchecked: number;
      readonly firstUnchecked: Location | null;
    }
);

export type ScopeStatus = "eligible" | "outside" | "excluded" | "unknown" | "test" | "inactive";

/** Counts describe origin selectors, including files with no imports. A custom predicate
 * can only speak for the files on which it actually ran. */
export interface RuleCoverage {
  readonly ruleId: string;
  readonly kind: string;
  readonly origin: "project" | "preset";
  readonly criteria: Readonly<Record<string, unknown>>;
  readonly message: string | null;
  /** Unit tracked by a winning import restriction. Order matters for member-level debt. */
  readonly baselineUnit?: "import" | "member" | "path";
  readonly eligible: number;
  readonly excluded: number;
  readonly unknown: number;
  readonly exceptedImports: number;
  readonly findings: number;
  readonly selected?: readonly { readonly file: string; readonly status: ScopeStatus }[];
  readonly missing?: readonly string[];
  /** Exact local destinations named by positive imports({ to }) clauses and absent from the inventory. */
  readonly missingTargets?: readonly string[];
  readonly markedOwners?: readonly string[];
}

/** Complete scan and proposed debt. Grouping and comparison leave the strict report intact. */
export interface Discovery {
  readonly report: Report;
  /** Named rules in project order. No coverage metadata is saved in a baseline. */
  readonly coverage?: readonly RuleCoverage[];
  /** Number of files checked by each optional source policy. Zero means no coverage. */
  readonly coding?: Readonly<NonNullable<Evidence["coding"]>>;
  /** Context for choosing a policy. Never included in findings or baseline comparisons. */
  readonly decisions?: readonly Decision[];
  readonly areas: readonly Area[];
  readonly priorities: readonly Priority[];
  readonly observations: readonly Observation[];
  readonly baseline: Baseline;
}

/** A trusted reference can only shrink. An outdated reference must retire its resolved entries. */
export interface Comparison {
  readonly status: "clean" | "regression" | "stale";
  readonly known: number;
  readonly added: readonly Observation[];
  readonly retired: readonly Entry[];
  readonly unapproved: readonly Entry[];
}
