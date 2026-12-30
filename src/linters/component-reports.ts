import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Origin, Emitted } from "../plugin/component-log.public.ts";

import type { PluginProject } from "../plugin/modules.public.ts";
import { directive, incomingDirectives } from "./directives.ts";
import type { NativeFinding } from "./report.ts";

export function restoreOrigins({
  token,
  origins,
  findings,
  canonical,
}: {
  token: string;
  origins: ReadonlyMap<string, Origin>;
  findings: NativeFinding[];
  canonical: (id: string) => string;
}) {
  for (const [index, finding] of findings.entries()) {
    const { at, rule, original } = finding;

    if (!original.message.startsWith(token)) continue;

    const id = original.message.slice(token.length, 2 * token.length);
    const origin = origins.get(id);

    if (!origin || !rule || canonical(rule) !== canonical(origin.rule) || origin.file !== at.file)
      throw new Error(
        `Cannot match the native component diagnostic at ${at.file}:${at.line}:${at.column}.`,
      );

    findings[index] = {
      ...finding,
      at: { file: at.file, line: origin.line, column: origin.column },
      original: { ...original, message: original.message.slice(2 * token.length) },
    };
  }
}

function identity({ file, rule, line, column, message }: Omit<Emitted, "kind">) {
  return JSON.stringify([file, rule, line, column, message]);
}

// Never load settings for clean files. A virtual script can have its own
// severity, so use the actual filename seen by the rule's create() call.
export function reportSettings(reports: readonly Emitted[], findings: readonly NativeFinding[]) {
  const files = new Set<string>();
  const warnings = new Set(
    findings
      .filter((f) => f.severity === "warning" && f.rule)
      .map(({ at, rule, original }) => JSON.stringify([at.file, rule, original.message])),
  );

  for (const report of reports) {
    if (report.astroClientBOM) files.add(report.file);

    if (warnings.has(JSON.stringify([report.file, report.rule, report.message])))
      files.add(report.reporter ?? report.file);
  }

  return files;
}

// ESLint processors can rewrite, drop or duplicate results after the visitor
// has returned. Compare only reports actually emitted by indexed import rules.
export function verifyReports({
  root,
  project,
  files,
  reports,
  findings,
  clients,
  warnings,
}: {
  root: string;
  project: PluginProject;
  files: readonly string[];
  reports: readonly Emitted[];
  findings: NativeFinding[];
  clients: ReadonlySet<string>;
  warnings: ReadonlyMap<string, ReadonlySet<string>>;
}) {
  const inventory = new Set(files);
  const byFile = Map.groupBy(reports, (report) => report.file);
  const received = new Map<string, number>();
  const warned = new Set<string>();
  const shifted = new Map<string, Emitted>();

  // The Astro processor counts the BOM on the first line of a client.
  // Require the real processor, virtual slot and exact emitted diagnostic.
  if (clients.size) {
    for (const report of reports)
      if (report.astroClientBOM && clients.has(report.file))
        shifted.set(identity({ ...report, column: report.column + 1 }), report);

    for (const report of reports) shifted.delete(identity(report));
  }

  for (const [index, finding] of findings.entries()) {
    const { at, rule, original } = finding;

    if (!rule || !inventory.has(at.file) || !byFile.has(at.file)) continue;

    let key = identity({ ...at, rule, message: original.message });
    const origin = shifted.get(key);

    if (origin) {
      findings[index] = { ...finding, at: { ...at, column: origin.column } };
      key = identity(origin);
    }

    if (finding.severity === "warning") warned.add(key);

    received.set(key, (received.get(key) ?? 0) + 1);
  }

  for (const [file, expected] of byFile) {
    if (!inventory.has(file)) continue;

    const module = project.modules.get(file);
    const component = module?.component;

    if (!component) continue;

    const missing: Emitted[] = [];

    for (const entry of expected) {
      const key = identity(entry);
      const count = received.get(key) ?? 0;

      if (warned.has(key) && !warnings.get(entry.reporter ?? file)?.has(entry.rule))
        throw new Error(
          `Cannot verify the warning severity of "${entry.rule}" at ${file}:${entry.line}:${entry.column}. Preserve the configured severity in the ESLint processor.`,
        );

      if (!count) missing.push(entry);
      else received.set(key, count - 1);
    }

    for (const entry of expected) {
      if (received.get(identity(entry)))
        throw new Error(
          `The ESLint processor duplicated "${entry.rule}" at ${file}:${entry.line}:${entry.column}.`,
        );
    }

    if (!missing.length) continue;

    const text = component.buffer ?? readFileSync(join(root, file), "utf8");

    for (const entry of missing) {
      const { selected } = incomingDirectives({
        policy: { format: "eslint", respectEslintDisableDirectives: true },
        comments: module.comments ?? [],
        reports: [{ ...entry, hidden: true }],
        component,
        text,
      });

      if ([...selected].some((comment) => directive(comment)?.includes("-disable"))) continue;

      throw new Error(
        `The ESLint processor dropped or changed "${entry.rule}" at ${file}:${entry.line}:${entry.column}. Preserve the original diagnostic and physical position.`,
      );
    }
  }
}
