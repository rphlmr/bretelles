import type { Dependency, Source } from "../engine/model/contract.public.ts";
import { matchesImport } from "../project.ts";
import type { IndexedProject } from "../plugin/modules.public.ts";

/** Match a resolved module or a literal specifier. A list gives equivalent entry points. */
type Names = string | readonly string[];

function includes(names: Names, name: string) {
  return typeof names === "string" ? names === name : names.includes(name);
}

/** Indexed endpoints, including private workspace files. Check edge.resolution for export visibility. */
export interface ImportSite {
  /** Snapshot shared by all imports, including files outside the selected scope. */
  readonly project: IndexedProject;
  /** Original import or re-export, including the specifier as written. */
  readonly edge: Dependency;
  /** Indexed destination path when available. Otherwise the original module specifier. */
  readonly resolved: string;
  /** Match either the indexed destination or the literal specifier. Includes type imports. */
  readonly imports: (target: Names) => boolean;
  /** Match a runtime dependency, optionally limited to original export names. Includes opaque access. */
  readonly importsRuntime: (target: Names, member?: Names) => boolean;
  /** Indexed file containing the statement. */
  readonly from: Source;
  /** Indexed destination, including targets kept by analyze. Absent for unresolved or external imports. */
  readonly to: Source | undefined;
}

export function importSite(
  project: IndexedProject,
  site: Pick<ImportSite, "edge" | "from" | "to">,
): ImportSite {
  const { edge, to } = site;
  const imports = (target: Names) =>
    includes(target, edge.specifier) || (to !== undefined && includes(target, to.file));

  return {
    project,
    ...site,
    resolved: to?.file ?? edge.specifier,
    imports,
    importsRuntime(target, member) {
      if (edge.phase !== "runtime" || !imports(target)) return false;

      if (member === undefined) return true;

      const matches = (name: string) =>
        matchesImport(edge, { member: name, phase: "runtime", includeOpaque: true });

      return typeof member === "string" ? matches(member) : member.some(matches);
    },
  };
}
