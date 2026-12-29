import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";

import { noLintDisable, sharedSources, type Linter, type LinterFinding } from "./linters.ts";
import { readProject } from "./project.ts";
import { defineBretelles, type ConfigInput } from "./config.ts";
import type { Finding } from "./diagnostics.ts";

const usage = `Usage: bretelles [check|discover|explain] [options] [path ...]
       bretelles rules [name] [--json]

Use rules to read project conventions before editing. It loads the config without scanning or linting.
Use check to verify changes. Use discover for a non-blocking assessment.

Load bretelles.config.ts or the named "bretelles" export from oxlint.config.ts in the calling directory.
Paths limit the selection, keeping the full graph.
  --root DIRECTORY   Inspect another source root with explain or --trace-imports.
  --json             Print results as JSON.
  --details          Include non-blocking reviews in terminal output.
  --trace-imports    List resolutions from selected sources.
  -h, --help         Print help without loading any config.

Check exits 0 on success, 1 for violations, 2 for invalid input or an incomplete check.`;

function count(value: number, label: string) {
  return `${value} ${label}${value === 1 ? "" : "s"}`;
}

function indent(value: string) {
  return value.replaceAll("\n", "\n  ");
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

interface Convention {
  name: string;
  linter?: string;
  guideline?: string;
}

function prepareLinters(config: ConfigInput, mode: "rules" | "check") {
  const root = realpathSync(".");
  return config.linters.map((linter) => linter.prepare?.(root, mode) ?? linter);
}

function guidedNames(linters: readonly Linter[], strict: boolean): Convention[] {
  const names: Convention[] = linters.flatMap((linter) =>
    (linter.guidance ?? []).map((entry) => ({
      ...entry,
      name: `${linter.name}/${entry.name}`,
      linter: linter.name,
    })),
  );

  if (strict && linters.some((linter) => linter.supportsStrict)) {
    names.push(noLintDisable);
  }

  return names;
}

async function listRules({ args, load }: CheckerOptions) {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log(usage);
    return 0;
  }

  if (positionals.length > 1) throw new Error("Use bretelles rules with at most one rule name.");

  const [requested] = positionals;
  const config = defineBretelles(await load());
  const conventions = guidedNames(prepareLinters(config, "rules"), config.strict);

  const rules =
    requested === undefined ? conventions : conventions.filter((rule) => rule.name === requested);

  if (requested !== undefined && !rules.length)
    throw new Error(
      `Unknown rule "${requested}". Run bretelles rules to list project conventions.`,
    );

  if (values.json) console.log(JSON.stringify({ rules }));
  else {
    if (!rules.length) console.log("No project conventions configured.");

    for (const rule of rules) {
      console.log(rule.name);

      if (rule.guideline) console.log(`  ${indent(rule.guideline)}`);
    }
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
    const inspect = options.explain || options.trace;

    if (!inspect && root !== realpathSync(".")) {
      throw new Error(
        "Run linters from the trusted checkout. Use explain or --trace-imports to inspect another --root.",
      );
    }

    const linters = prepareLinters(config, inspect ? "rules" : "check");
    const requested = sharedSources(linters.map((linter) => linter.sources));
    const project =
      inspect || requested
        ? readProject({
            ...sharedSources([config.sources, requested]),
            root,
            scope: options.scope,
            allowTargetScope: !inspect,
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
      checked: analyzed,
      total: project?.files.size ?? 0,
      imports: imports.length,
      ...(importsOnly && { importsOnly: { files: importsOnly, imports: extra.length } }),
    };

    if (project && (options.explain || options.trace)) {
      const dependencies = [...imports, ...extra];

      if (options.json)
        console.log(
          JSON.stringify({
            ...stats,
            ...(options.trace ? { dependencies } : { sources }),
          }),
        );
      else if (options.trace) {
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

    const reports = linters.map((linter) => ({
      name: linter.name,
      ...linter.run({
        root,
        scope: options.scope,
        strict: config.strict,
        ...(linter.sources && project && { snapshot: { project } }),
      }),
    }));
    const summaries = reports.map(({ name, checked, failed }) => ({ name, checked, failed }));
    const configWarnings = reports.flatMap((report) =>
      (report.configWarnings ?? []).map((message) => ({ linter: report.name, message })),
    );
    const findings = reports.flatMap((report) => report.findings);
    const infos = findings.filter((f) => f.severity === "info");
    const reviews = findings.filter((f) => f.review);
    const warnings = findings.filter((f) => f.severity === "warning" && !f.review);
    const suppressions = reports.flatMap((report) => report.suppressions ?? []);
    const blocking = [
      ...new Map(suppressions.map((issue) => [JSON.stringify(issue.at), issue])).values(),
      ...findings.filter((f) => f.severity === "error"),
    ];
    const failed = blocking.length > 0 || reports.some((report) => report.failed);
    const guided = options.discover
      ? guidedNames(linters, config.strict).map((entry) => entry.name)
      : [];

    if (options.json) {
      console.log(
        JSON.stringify({
          ...stats,
          ...(guided.length && { guided }),
          issues: blocking,
          reviews,
          warnings,
          linters: summaries,
          ...(infos.length && { infos }),
          ...(configWarnings.length && { configWarnings }),
        }),
      );
    } else {
      if (options.discover) {
        if (guided.length) {
          console.log(`Guided lint rules: ${guided.join(", ")}`);
        }

        console.log("Run bretelles rules to read project conventions.");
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

      for (const report of summaries)
        console.log(`${report.name} checked ${count(report.checked, "file")}.`);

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
