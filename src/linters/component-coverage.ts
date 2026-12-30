import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { componentLog, Registration } from "../plugin/component-log.public.ts";

import { localTarget, type Dependency, type Location } from "../engine/model/contract.public.ts";
import type { ComponentLayout } from "../formats/positions.public.ts";
import { formatFor, type Format } from "../formats/contract.public.ts";
import { readDocument } from "../formats/read.public.ts";
import { pathIn } from "../definitions/selection.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { inspectImportRules } from "./activation.ts";
import { configFor } from "./config-files.ts";
import type { NativeFinding } from "./report.ts";
import { reportSettings, restoreOrigins, verifyReports } from "./component-reports.ts";

type Lookup = Omit<Parameters<typeof inspectImportRules>[0], "files">;

function slotAt(edge: Location) {
  const before = ({ line, column }: { line: number; column: number }) =>
    edge.line < line || (edge.line === line && edge.column < column);

  return ({ from, to }: Pick<ComponentLayout["scripts"][number], "from" | "to">) =>
    !before(from) && before(to);
}

interface Missing {
  block: number;
  rule: string;
  edge: Dependency;
  client: boolean;
}

interface Coverage extends Lookup {
  project: PluginProject | undefined;
  formats: readonly Format[];
  log: NonNullable<ReturnType<typeof componentLog>>;
}

function documentLayout(file: string, input: Coverage): ComponentLayout {
  const component = input.project?.modules.get(file)?.component;

  if (component) return component;

  // Syntax-only helpers have no shared index. Read a document only when it
  // received a diagnostic and actually produced virtual script visitors.
  const path = realpathSync(join(input.root, file));
  pathIn(input.root, path);
  const text = readFileSync(path, "utf8");
  const doc = readDocument({ file, text }, "astro");

  return doc.layout("astro");
}

function assignReporters({
  input,
  registrations,
  findings,
}: {
  input: Coverage;
  registrations: Registration[];
  findings: NativeFinding[];
}) {
  const byFile = Map.groupBy(registrations, (entry) => entry.file);
  const layouts = new Map<string, ComponentLayout>();

  for (const [index, finding] of findings.entries()) {
    const { at, rule } = finding;
    const paths = byFile.get(at.file);

    if (!rule || !input.rules.fromPlugin(rule) || formatFor(at.file, input.formats) !== "astro")
      continue;

    const layout = layouts.get(at.file) ?? documentLayout(at.file, input);
    layouts.set(at.file, layout);
    const where = slotAt(at);
    const ordinal = layout.scripts.find(where)?.ordinal ?? layout.inactive?.find(where)?.ordinal;

    if (!ordinal) continue;

    const match = paths?.find(
      (entry) => entry.rule === rule && entry.reporter.startsWith(`${at.file}/${ordinal}_`),
    );

    // A third-party rule in the client can reuse a physical plugin's ID.
    // A path that was never observed must not inherit its review exemption.
    findings[index] = { ...finding, reporter: match?.reporter ?? null };
  }
}

// The native host alone decides which rules run. A processor can omit an
// entire block, so a successful lint of the file is insufficient evidence.
export function componentCoverage(input: Coverage) {
  const { project, plugins, canonical } = input;
  const byOwner = Map.groupBy(plugins.sources, (source) => source.configFile);
  const virtual = new Map<string, Set<string>>();
  function reporters(files: readonly string[]) {
    if (!virtual.size) return;

    return [...files, ...files.flatMap((file) => [...(virtual.get(file) ?? [])])];
  }

  function verify(files: readonly string[], findings: NativeFinding[]) {
    const { visits, reports, origins, registrations } = input.log.read(canonical);

    if (input.host.engine === "eslint" && input.formats.some(({ name }) => name === "astro")) {
      for (const { file, reporter } of registrations) {
        if (!formatFor(file, input.formats)) continue;

        const current = virtual.get(file) ?? new Set<string>();
        current.add(reporter);
        virtual.set(file, current);
      }

      assignReporters({ input, registrations, findings });
    }

    const { token } = input.log;

    if (token) restoreOrigins({ token, origins, findings, canonical });

    if (!project) return;

    const missing = new Map<string, Missing[]>();
    const fatal = Map.groupBy(
      findings.filter(
        (f) =>
          f.rule === null &&
          f.severity === "error" &&
          "fatal" in f.original &&
          f.original.fatal === true,
      ),
      (f) => f.at.file,
    );

    for (const file of files) {
      const module = project.modules.get(file);
      const layout = module?.component;

      if (!layout || !project.files.has(file)) continue;

      const owner = configFor(file, plugins.configFiles) ?? "";
      const sources = [...(byOwner.get(owner) ?? []), ...(byOwner.get("bunfig.toml") ?? [])];
      const rules = new Set(sources.flatMap((source) => source.imports).map(canonical));
      const required: Missing[] = [];
      const checked = new Set<number>();
      const selected = project.selected.has(file);

      for (const edge of module.dependencies) {
        const target = localTarget(project, edge);

        if (!selected && (!target || !project.selected.has(target))) continue;

        const block = layout.scripts.findIndex(slotAt(edge));

        // A single Program visit covers every indexed edge in this region.
        if (checked.has(block)) continue;

        checked.add(block);
        const client = layout.format === "astro" && layout.scripts[block]?.region.role === "client";

        for (const rule of rules) {
          const seen = visits.get(file)?.get(rule);

          if (seen?.has(block) || (!client && seen?.has("document"))) continue;

          required.push({ block, rule, edge, client });
        }
      }

      if (!required.length) continue;

      // The physical document may have the rule off and its virtual scripts
      // on. A fatal parse can prevent create() from ever being called there.
      for (const failure of fatal.get(file) ?? []) {
        const where = slotAt(failure.at);

        if (layout.inactive?.some(where)) continue;

        const block = layout.scripts.findIndex(where);

        const absent = required.find((item) => block < 0 || block === item.block);

        if (!absent) continue;

        const { edge, rule } = absent;
        throw new Error(
          `Cannot verify "${rule}" at ${file}:${edge.line}:${edge.column}. ${failure.original.message}`,
        );
      }

      missing.set(file, required);
    }

    const inspect = reports.length ? reportSettings(reports, findings) : new Set<string>();

    for (const file of missing.keys()) inspect.add(file);

    const { clients, warnings } = inspectImportRules(
      { ...input, files: [...inspect] },
      ({ file, rule, clientScripts }) => {
        const absent = missing
          .get(file)
          ?.find((item) => item.rule === rule && (!item.client || !clientScripts));

        if (!absent) return;

        const { edge, client } = absent;
        const failure = findings.find(
          (f) => f.at.file === file && f.rule === null && f.severity === "error",
        );

        const how = client
          ? "Enable the Astro client script processor or disable this rule for the file."
          : "Use a parser or processor that visits this region, or disable this rule for the file.";

        throw new Error(
          `Cannot verify "${rule}" at ${file}:${edge.line}:${edge.column}. ${failure?.original.message ?? `Missing native visit for the ${edge.region?.role ?? "component"} import. ${how}`}`,
        );
      },
    );

    if (reports.length)
      verifyReports({ root: input.root, project, files, reports, findings, clients, warnings });
  }

  return { verify, reporters };
}
