import { existsSync, readFileSync } from "node:fs";
import * as z from "zod";
import { selectedFiles } from "../definitions/selection.public.ts";
import type { LinterFinding } from "../linters.ts";

export interface NativeFinding extends Pick<LinterFinding, "at" | "severity" | "original"> {
  /** Actual virtual path, or null if a processor's script has no observed SDK registration. */
  readonly reporter?: string | null;
  /** A parser error can be unrelated to any rule. */
  readonly rule: string | null;
}

export interface NativeReport {
  /** Bun can return either native format. Use the actual report to choose the directive syntax. */
  format: "eslint" | "oxlint";
  checked: number;
  /** Only some native reports include a complete list of checked paths. */
  files?: string[];
  findings: NativeFinding[];
  warning?: string;
}

interface Selection {
  label: string;
  report: NativeReport;
  inventory: readonly string[];
  paths: readonly string[];
  strict: boolean;
  token: string | undefined;
  trace: string | undefined;
  accepts: ((file: string) => boolean) | undefined;
  warningLimit: number | undefined;
  exitCode: number;
}

const Incoming = z.object({
  id: z.uuid(),
  file: z.string(),
  rule: z.string(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});

export type IncomingReport = Omit<z.output<typeof Incoming>, "id"> & { hidden?: true };

function incomingReports(trace: string | undefined) {
  const pending = new Map<string, IncomingReport>();

  if (!trace || !existsSync(trace)) return pending;

  for (const entry of readFileSync(trace, "utf8").trimEnd().split("\n")) {
    const report = Incoming.parse(JSON.parse(entry));
    pending.set(report.id, report);
  }

  return pending;
}

/** Keep host diagnostics in scope, plus cross-file findings marked by the native plugin. */
export function focusReport(input: Selection) {
  const { report, strict, token, warningLimit, exitCode } = input;
  const { accepts } = input;
  const inventory = accepts ? input.inventory.filter(accepts) : input.inventory;
  const checkedFiles = selectedFiles({ ...input, inventory, requireAll: !accepts });
  const pending = incomingReports(input.trace);
  const relevant: NativeFinding[] = [];
  const incoming: IncomingReport[] = [];

  function blocks(findings: readonly NativeFinding[]) {
    let warnings = 0;

    for (const { severity } of findings) {
      if (severity === "error") return true;

      if (severity === "warning" && warningLimit !== undefined && ++warnings > warningLimit)
        return true;
    }

    return false;
  }

  for (const finding of report.findings) {
    const { original, at } = finding;

    if (token && original.message.startsWith(token) && (!accepts || accepts(at.file))) {
      const text = original.message.slice(token.length);
      const id = text.slice(0, token.length);
      const traced = pending.get(id);

      if (traced) pending.delete(id);

      // Only comments targeting an actual incoming finding can extend a strict check.
      if (strict && finding.rule && !checkedFiles.has(at.file))
        incoming.push(traced ?? { ...at, rule: finding.rule });

      relevant.push({
        ...finding,
        original: { ...original, message: traced ? text.slice(token.length) : text },
      });
    } else if (checkedFiles.has(at.file)) {
      relevant.push(finding);
    }
  }

  const files = [...checkedFiles];

  if (pending.size) {
    // Standalone Oxlint can hide reports behind its own directives.
    const allowed = new Set(inventory);

    for (const item of pending.values())
      if (allowed.has(item.file) && !checkedFiles.has(item.file))
        incoming.push({ ...item, hidden: true });
  }

  return {
    report: { ...report, findings: relevant, ...(report.files && { files }) },
    files: strict ? files : [],
    checkedFiles: files,
    incoming,
    // Visiting more candidates is an implementation detail. Only actual
    // incoming diagnostics extend the user's selection for discovery.
    inspected: [
      ...new Set([
        ...files,
        ...relevant.map(({ at }) => at.file),
        ...incoming.map(({ file }) => file),
      ]),
    ],
    // Drop a native failure only if removing unrelated findings explains it.
    // Native warning limits count reviews before Bretelles applies its own policy.
    exitCode: exitCode !== 0 && !blocks(relevant) && blocks(report.findings) ? 0 : exitCode,
    warningLimit,
  };
}
