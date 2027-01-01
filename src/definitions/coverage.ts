import type { RuleCoverage, ScopeStatus } from "../adoption/contract.ts";
import type { Report, Source } from "../engine/model/contract.ts";
import type { Rule } from "./rules.public.ts";
import { isSynchronous } from "../engine/config/validation.public.ts";
import { describeCriteria, previewFile, selectorInfo } from "./selector-info.ts";

export interface CoverageRequest {
  readonly rules: RuleCoverage[];
  readonly includeFiles: boolean;
}

interface Registration {
  readonly ruleId: string;
  readonly origin: RuleCoverage["origin"];
  readonly rule: Rule;
}

interface Inspection {
  readonly report: Report;
  readonly files: ReadonlySet<string>;
  readonly destinations: ReadonlySet<string>;
  readonly selected: ReadonlySet<string> | undefined;
  readonly findings: ReadonlyMap<string, number>;
}

/** Observe actual calls only. A skipped predicate or message must stay skipped. */
function watch(registration: Registration) {
  const { ruleId, origin, rule } = registration;
  const { kind, message, ...criteria } = rule;
  const { from } = rule;
  const info = from && selectorInfo(from);
  const targetInfo =
    "target" in rule && typeof rule.target === "function" ? selectorInfo(rule.target) : undefined;
  const observed = new Map<string, ScopeStatus>();
  let exceptedImports = 0;
  let checked = rule;
  if (from && isSynchronous(from)) {
    checked = {
      ...checked,
      from(source: Source) {
        const match = from(source);
        const previous = observed.get(source.file);
        const status = match ? "eligible" : "outside";
        observed.set(source.file, previous && previous !== status ? "unknown" : status);
        return match;
      },
    };
  }
  if ("target" in checked && typeof checked.target === "function") {
    const observe = targetInfo?.observe;
    if (observe)
      checked = {
        ...checked,
        target: (context) =>
          observe(context, () => {
            exceptedImports++;
          }),
      };
  }

  function summarize({
    report,
    files,
    destinations,
    selected,
    findings,
  }: Inspection): RuleCoverage {
    const entries: { file: string; status: ScopeStatus }[] = [];
    const owners = new Set<string>();
    const missing = info?.only?.filter((file) => !files.has(file)) ?? [];
    const missingTargets = targetInfo?.targetFiles?.filter((file) => !destinations.has(file));
    const optional =
      rule.kind === "require-registration" &&
      rule.when === "registry-exists" &&
      !files.has(rule.registry);
    if (rule.kind === "require-registration" && !files.has(rule.registry))
      missing.push(rule.registry);
    let eligible = 0;
    let excluded = 0;
    let unknown = 0;
    function status(source: Source): ScopeStatus {
      if (source.role === "test") return "test";
      if (optional) return "inactive";
      if (rule.kind === "require-registration" && rule.registry === source.file) return "outside";
      if (rule.kind === "keep-private" && source.role !== "entry") return "outside";
      if (!from) return "eligible";
      const result = observed.get(source.file);
      if (result === "eligible" || result === "unknown") return result;
      const preview = previewFile({ selector: from, source, rejected: result === "outside" });
      return preview === "unknown" && result ? result : preview;
    }
    for (const source of report.sources) {
      const state = status(source);
      if (state === "eligible") {
        eligible++;
        if (info?.marked && source.owner) owners.add(source.owner);
      }
      if (state === "excluded") excluded++;
      if (state === "unknown") unknown++;
      if (selected?.has(source.file)) entries.push({ file: source.file, status: state });
    }
    return {
      ruleId,
      kind,
      origin,
      criteria: describeCriteria(criteria),
      message: typeof message === "string" ? message : null,
      ...(rule.kind === "forbid-import" && { baselineUnit: rule.members ? "member" : "import" }),
      ...(rule.kind === "forbid-reachable-import" && { baselineUnit: "path" }),
      eligible,
      excluded,
      unknown,
      exceptedImports,
      findings: findings.get(ruleId) ?? 0,
      ...(selected && { selected: entries }),
      ...(missing.length > 0 && { missing }),
      ...(missingTargets?.length && { missingTargets }),
      ...(info?.marked && { markedOwners: [...owners].toSorted() }),
    };
  }
  return { checked, summarize };
}

/** One per scan. Keep the report and the baseline identical with and without explanations. */
export function createCoverage(request: CoverageRequest) {
  const observers: ReturnType<typeof watch>[] = [];
  return {
    register(input: Registration) {
      const observer = watch(input);
      observers.push(observer);
      return observer.checked;
    },
    finish(report: Report) {
      const files = new Set(
        report.sources.filter((source) => source.role !== "test").map((source) => source.file),
      );
      const destinations = new Set(report.sources.map((source) => source.file));
      const selected = request.includeFiles ? new Set(report.selected) : undefined;
      const findings = new Map<string, number>();
      for (const issue of report.issues) {
        if ("ruleId" in issue && issue.ruleId)
          findings.set(issue.ruleId, (findings.get(issue.ruleId) ?? 0) + 1);
      }
      for (const observer of observers)
        request.rules.push(observer.summarize({ report, files, destinations, selected, findings }));
    },
  };
}
