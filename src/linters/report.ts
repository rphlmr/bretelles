import { existsSync, readFileSync } from "node:fs";
import * as z from "zod";
import { selectedFiles } from "../definitions/selection.public.ts";
import type { LinterFinding } from "../linters.ts";

export interface NativeFinding extends Pick<LinterFinding, "at" | "severity" | "original"> {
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
  denyWarnings: boolean;
  failed: boolean;
}

const Incoming = z.object({
  file: z.string(),
  rule: z.string(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});

export type HiddenReport = z.output<typeof Incoming>;

function key({ file, rule, line, column }: HiddenReport) {
  return JSON.stringify([file, rule, line, column]);
}

function incomingReports(trace: string | undefined, inventory: readonly string[]) {
  const pending = new Map<string, HiddenReport>();

  if (!trace || !existsSync(trace)) return pending;

  const allowed = new Set(inventory);

  for (const entry of readFileSync(trace, "utf8").trimEnd().split("\n")) {
    const report = Incoming.parse(JSON.parse(entry));

    if (allowed.has(report.file)) pending.set(key(report), report);
  }

  return pending;
}

/** Keep host diagnostics in scope, plus cross-file findings marked by the native plugin. */
export function focusReport(input: Selection) {
  const { report, strict, token, denyWarnings, failed } = input;
  const { accepts } = input;
  const inventory = accepts ? input.inventory.filter(accepts) : input.inventory;
  const checkedFiles = selectedFiles({ ...input, inventory, requireAll: !accepts });
  const pending = incomingReports(input.trace, inventory);
  const relevant: NativeFinding[] = [];
  const blocks = ({ severity }: NativeFinding) =>
    severity === "error" || (severity === "warning" && denyWarnings);
  let unrelatedFailure = false;

  for (const finding of report.findings) {
    const { original, at } = finding;

    if (token && original.message.startsWith(token) && (!accepts || accepts(at.file))) {
      if (finding.rule) pending.delete(key({ ...at, rule: finding.rule }));

      relevant.push({
        ...finding,
        original: { ...original, message: original.message.slice(token.length) },
      });
    } else if (checkedFiles.has(at.file)) {
      relevant.push(finding);
    } else if (blocks(finding)) {
      unrelatedFailure = true;
    }
  }

  const files = [...checkedFiles];
  const hidden = [...pending.values()].filter(({ file }) => !checkedFiles.has(file));

  return {
    report: { ...report, findings: relevant, ...(report.files && { files }) },
    files: strict ? files : [],
    checkedFiles: files,
    hidden,
    // Visiting more candidates is an implementation detail. Only actual
    // incoming diagnostics extend the user's selection for discovery.
    inspected: [
      ...new Set([
        ...files,
        ...relevant.map(({ at }) => at.file),
        ...hidden.map(({ file }) => file),
      ]),
    ],
    // An unexplained failure must never become a successful check.
    failed: failed && (!unrelatedFailure || relevant.some(blocks)),
  };
}
