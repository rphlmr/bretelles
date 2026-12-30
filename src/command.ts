import { realpathSync, statSync } from "node:fs";
import { parseArgs } from "node:util";

import {
  checksDirectives,
  noInlineConfig,
  sharedSources,
  type Linter,
  type LinterFinding,
  type LinterReport,
  type PrepareInput,
  type Guidance,
} from "./linters.ts";
import { readProject } from "./project.ts";
import { defineBretelles, type ConfigInput } from "./config.ts";
import type { Finding } from "./diagnostics.ts";
import { checkedReports, pathIn } from "./definitions/selection.public.ts";
import { ProjectPathSchema } from "./definitions/contract.public.ts";

const usage = `Usage: bretelles [check|discover|explain] [options] [path ...]
       bretelles rules [name] [--file path] [--details] [--json]

Use rules to read project conventions before editing. It loads the config without scanning or linting.
Use rules --file to see the native config and severity. Explicit guidance from the calling directory takes precedence.
Use check to verify changes. Use discover for a non-blocking assessment.

Load bretelles.config.ts or bretelles.config.mts, or the named "bretelles" export from oxlint.config.ts or oxlint.config.mts in the calling directory.
Paths limit the selection, keeping the full graph.
  --file FILE        Inspect native rule settings for one checkout file without linting it.
  --root DIRECTORY   Inspect another source root with explain or --trace-imports.
  --json             Print results as JSON.
  --details          Show disabled rules with rules --file, or individual reviews with check and discover.
  --trace-imports    List resolutions from selected sources.
  -h, --help         Print help without loading any config.

Check exits 0 on success, 1 for violations, 2 for invalid input or an incomplete check.`;

function count(value: number, label: string) {
  return `${value} ${label}${value === 1 ? "" : "s"}`;
}

function indent(value: string) {
  return value.replaceAll("\n", "\n  ");
}

function printFailure(report: LinterReport & { name: string }, details = false) {
  const { name, failure } = report;

  if (!failure) return;

  if (failure.kind === "native-exit") {
    console.log(
      `${name} exited with code ${failure.exitCode}. The diagnostics do not explain this failure.`,
    );
    return;
  }

  const reviews = failure.includesReviews ? report.findings.filter((f) => f.review).length : 0;
  const included = reviews ? `, including ${count(reviews, "review")}` : "";
  const hint = reviews && !details ? " Use --details to see the reviews." : "";
  console.log(
    `${name} failed. ${count(failure.count, "warning")} exceeded the limit of ${failure.limit}${included}.${hint}`,
  );
}

function format(finding: Finding | LinterFinding) {
  const { rule, at, message, guideline } = finding;
  const external = "linter" in finding;
  const label = finding.review ? "review" : external ? finding.severity : "error";
  const name = external ? `${finding.linter}/${rule}` : rule;
  const prefix = `${at.file}:${at.line}:${at.column} [${label}] ${name}`;

  // Some native messages include advice. Keep the evidence and identify which instruction wins.
  if (external && guideline)
    return `${prefix}\n  Native diagnostic (context only)  ${indent(message)}\n  Project guideline (takes precedence)  ${indent(guideline)}`;

  const detail = external ? finding.original.help : guideline;

  return `${prefix}  ${message}${detail ? `\n  ${indent(detail)}` : ""}`;
}

interface CheckerOptions {
  /** Load the trusted calling project's configuration, even if `--root` points elsewhere. */
  readonly load: () => Promise<ConfigInput> | ConfigInput;
  /** CLI arguments after the executable name. */
  readonly args: readonly string[];
}

function parse(args: readonly string[]) {
  const [first, ...rest] = args;
  const command =
    first === "check" || first === "discover" || first === "explain" ? first : undefined;
  const { values, positionals } = parseArgs({
    args: command ? rest : [...args],
    allowPositionals: true,
    options: {
      root: { type: "string", default: "." },
      help: { type: "boolean", short: "h" },
      json: { type: "boolean" },
      details: { type: "boolean" },
      "trace-imports": { type: "boolean" },
      explain: { type: "boolean" },
      discover: { type: "boolean" },
    },
  });

  if (!values.root) throw new Error("Provide a directory after --root.");

  const explain = command === "explain" || values.explain;
  const discover = command === "discover" || values.discover;
  const trace = values["trace-imports"];

  if ([explain, discover, trace].filter(Boolean).length > 1)
    throw new Error("Choose one reporting mode.");

  return { ...values, explain, discover, trace, scope: positionals };
}

interface Convention extends Guidance {
  linter?: string;
}

function prepareLinters(config: ConfigInput, request: PrepareInput) {
  const prepared: Linter[] = [];

  for (const linter of config.linters) {
    const input = {
      ...request,
      strict: config.strict ?? true,
      ...(config.formats && { formats: config.formats }),
      ...(config.sources && { sources: config.sources }),
    };
    const result = linter.prepare ? linter.prepare(input) : linter;

    if (result) prepared.push(result);
    else if (!request.file) throw new Error(`${linter.name} did not prepare a check.`);
  }

  if (!prepared.length) throw new Error(`No linter covers "${request.file}".`);

  return prepared;
}

interface GuidanceScope {
  strict: boolean;
  formats: ConfigInput["formats"];
  file?: string | undefined;
  reports?: readonly LinterReport[];
}

function strictRule(
  linters: readonly Linter[],
  { file, reports, formats }: GuidanceScope,
): Guidance {
  if (!file && !reports) return noInlineConfig;

  const active = file
    ? checksDirectives(file, formats)
    : reports?.some(
        (report, index) =>
          linters[index]?.supportsStrict &&
          (report.directives?.length ||
            report.checkedFiles?.some((path) => checksDirectives(path, formats))),
      );

  if (active) return { ...noInlineConfig, status: "enabled", severity: "error" };

  const unknown = reports?.some(
    (report, index) => linters[index]?.supportsStrict && report.checked && !report.checkedFiles,
  );

  return { ...noInlineConfig, status: unknown ? "unknown" : "disabled" };
}

function guidedNames(linters: readonly Linter[], options: GuidanceScope): Convention[] {
  const effective = options.file || options.reports;
  const names: Convention[] = linters.flatMap((linter) =>
    (linter.guidance ?? []).map((entry) => ({
      ...entry,
      ...(effective && !entry.status && { status: "unknown" as const }),
      name: `${linter.name}/${entry.name}`,
      linter: linter.name,
    })),
  );

  if (options.strict && linters.some((linter) => linter.supportsStrict))
    names.push(strictRule(linters, options));

  return names;
}

function printRule(rule: Convention) {
  const state = rule.review
    ? " [warning · review]"
    : rule.status
      ? ` [${rule.severity ?? rule.status}]`
      : "";
  console.log(`${rule.name}${state}${rule.configFile ? ` · ${rule.configFile}` : ""}`);

  if (rule.status !== "disabled") console.log(`  ${indent(rule.guideline)}`);
}

async function listRules({ args, load }: CheckerOptions) {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      file: { type: "string" },
      details: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log(usage);
    return 0;
  }

  if (positionals.length > 1) throw new Error("Use bretelles rules with at most one rule name.");

  const [requested] = positionals;
  const file =
    values.file !== undefined
      ? ProjectPathSchema.parse(values.file.replace(/^\.\//, ""))
      : undefined;

  if (file) {
    pathIn(realpathSync("."), realpathSync(file));

    if (!statSync(file).isFile())
      throw new Error(`Expected an existing file for --file, received "${file}".`);
  }

  const config = defineBretelles(await load());
  const conventions = guidedNames(
    prepareLinters(config, { root: realpathSync("."), mode: "rules", ...(file && { file }) }),
    { strict: config.strict, formats: config.formats, file },
  );

  const rules =
    requested === undefined ? conventions : conventions.filter((rule) => rule.name === requested);

  if (requested !== undefined && !rules.length)
    throw new Error(
      `Unknown rule "${requested}". Run bretelles rules to list project conventions.`,
    );

  if (values.json) console.log(JSON.stringify({ ...(file && { file }), rules }));
  else {
    if (!rules.length) console.log("No project conventions configured.");
    else if (!file)
      console.log(
        "Guideline catalog. Some rules may be disabled. Run bretelles rules --file <path> to check which apply.\n",
      );

    const compact = file && !requested && !values.details;
    const visible = compact ? rules.filter((rule) => rule.status !== "disabled") : rules;
    const hidden = rules.length - visible.length;

    for (const rule of visible) printRule(rule);

    if (hidden)
      console.log(`${count(hidden, "disabled rule")} hidden. Use --details to list all rules.`);
  }

  return 0;
}

/**
 * Run the CLI with an injectable config loader. Writes to stdout and stderr.
 * Returns 0 on success, 1 for blocking findings and 2 for incomplete checks or invalid input.
 */
export async function runChecker({ args, load }: CheckerOptions): Promise<number> {
  try {
    if (args[0] === "rules") return await listRules({ args: args.slice(1), load });

    const options = parse(args);

    if (options.help) {
      console.log(usage);
      return 0;
    }

    const config = defineBretelles(await load());
    const root = realpathSync(options.root);
    const checkout = realpathSync(".");
    const local = root === checkout;
    const inspect = options.explain || options.trace;

    if (!inspect && !local) {
      throw new Error(
        "Run linters from the trusted checkout. Use explain or --trace-imports to inspect another --root.",
      );
    }

    const linters = prepareLinters(
      config,
      inspect
        ? { root: checkout, mode: "inspect", ...(local && { scope: options.scope }) }
        : { root, mode: options.discover ? "discover" : "check", scope: options.scope },
    );
    const requested = sharedSources(config.sources, linters);
    const project =
      inspect || requested
        ? readProject({
            ...(requested ?? config.sources),
            formats: config.formats,
            root,
            scope: options.scope,
            allowTargetScope: !inspect || (local && !!requested),
          })
        : undefined;
    const imports = project?.imports().filter((edge) => project.selected.has(edge.file)) ?? [];
    const sources = project
      ? [...project.sources.values()].filter(({ file }) => project.touches(file))
      : [];
    const analyzed = project?.selected.size ?? 0;
    const importsOnly = sources.length - analyzed;
    const extra = project?.additionalImports.filter(({ file }) => project.touches(file)) ?? [];
    const stats = {
      selected: analyzed,
      total: project?.files.size ?? 0,
      imports: imports.length,
      ...(importsOnly && { importsOnly: { files: importsOnly, imports: extra.length } }),
    };

    if (project && (options.explain || options.trace)) {
      const dependencies = [...imports, ...extra];
      const basis = local && requested ? "shared" : "projection";

      if (options.json) {
        console.log(
          JSON.stringify({
            index: { ...stats, basis },
            ...(options.trace ? { dependencies } : { sources }),
          }),
        );
        return 0;
      }

      const description =
        basis === "shared" ? "Shared project index" : "Source projection from the current checkout";
      const callers = importsOnly ? ` Read imports from ${count(importsOnly, "file")}.` : "";
      console.log(`${description}. Selected ${analyzed}/${stats.total} files.${callers}`);

      if (options.trace) {
        for (const edge of dependencies)
          console.log(
            `${edge.file}:${edge.line} [${edge.phase}] ${edge.specifier} → ${edge.target ?? "?"} (${edge.resolution})`,
          );
      } else {
        const byCaller = Map.groupBy(dependencies, (edge) => edge.file);

        for (const source of sources) {
          const label = source.importsOnly ? " (imports only)" : "";
          const workspace =
            source.workspace === "" ? "(root package)" : (source.workspace ?? "(none)");
          console.log(
            `${source.file} | workspace ${workspace} | ${byCaller.get(source.file)?.length ?? 0} imports${label}`,
          );
        }
      }

      return 0;
    }

    const reports = checkedReports({
      root,
      scope: options.scope,
      reports: linters.map((linter) => ({
        name: linter.name,
        ...linter.run({
          root,
          scope: options.scope,
          strict: config.strict,
          ...(linter.sources && project && { snapshot: { project } }),
        }),
      })),
    });
    const configWarnings = reports.flatMap((report) =>
      (report.configWarnings ?? []).map((message) => ({ linter: report.name, message })),
    );
    const findings = reports.flatMap((report) => report.findings);
    const infos = findings.filter((f) => f.severity === "info");
    const reviews = findings.filter((f) => f.review);
    const warnings = findings.filter((f) => f.severity === "warning" && !f.review);
    const directives = reports.flatMap((report) => report.directives ?? []);
    const blocking = [
      ...new Map(directives.map((issue) => [JSON.stringify(issue.at), issue])).values(),
      ...findings.filter((f) => f.severity === "error"),
    ];
    const failed = blocking.length > 0 || reports.some((report) => report.failed);
    const guided = options.discover
      ? guidedNames(
          linters.map((linter, i) => ({
            ...linter,
            guidance: reports[i]?.guidance ?? linter.guidance ?? [],
          })),
          { strict: config.strict, formats: config.formats, reports },
        )
      : [];

    if (options.json) {
      console.log(
        JSON.stringify({
          index: project ? stats : null,
          ...(options.discover && { rules: guided }),
          issues: blocking,
          reviews,
          warnings,
          linters: reports.map((report) => ({
            name: report.name,
            checked: report.checked,
            failed: report.failed,
            failure: report.failure,
          })),
          ...(infos.length && { infos }),
          ...(configWarnings.length && { configWarnings }),
        }),
      );
    } else {
      if (options.discover) {
        for (const rule of guided) printRule(rule);

        console.log("Run bretelles rules --file <path> to inspect one file.");
      }

      for (const warning of configWarnings)
        console.warn(`[warning] ${warning.linter}  ${warning.message}`);

      for (const finding of [
        ...blocking,
        ...warnings,
        ...infos,
        ...(options.details ? reviews : []),
      ])
        console.log(format(finding));

      for (const report of reports) {
        console.log(`${report.name} checked ${count(report.checked, "file")}.`);
        printFailure(report, options.details);
      }

      const coverage =
        project && (analyzed || !importsOnly) ? `Selected ${analyzed}/${stats.total} files. ` : "";
      const callers = importsOnly ? `Read imports from ${count(importsOnly, "file")}. ` : "";
      console.log(
        `${coverage}${callers}${count(blocking.length, "error")}. ${count(warnings.length + configWarnings.length, "warning")}. ${count(reviews.length, "review")}.`,
      );
    }

    return failed && !options.discover ? 1 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}
