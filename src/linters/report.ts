import { parent } from "../engine/ownership/contract.public.ts";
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
  token: string;
  denyWarnings: boolean;
  failed: boolean;
}

// Match both explicit files and directory requests. A check must cover every
// request, even when the host only reports diagnostics from unrelated files.
export function selectedFiles({
  label,
  inventory,
  paths,
}: Pick<Selection, "label" | "inventory" | "paths">) {
  const requested = new Set(paths);
  const missing = new Set(paths);
  const files = new Set<string>();

  for (const file of inventory) {
    for (let path = file; ; path = parent(path)) {
      if (requested.has(path)) {
        missing.delete(path);
        files.add(file);
      }

      if (!path) break;
    }
  }

  for (const path of missing) throw new Error(`${label} checked no files under "${path}".`);

  return files;
}

/** Keep host diagnostics in scope, plus cross-file findings marked by the native plugin. */
export function focusReport(input: Selection) {
  const { report, strict, token, denyWarnings, failed } = input;
  const checkedFiles = selectedFiles(input);
  const relevant: NativeFinding[] = [];
  const blocks = ({ severity }: NativeFinding) =>
    severity === "error" || (severity === "warning" && denyWarnings);
  let unrelatedFailure = false;

  for (const finding of report.findings) {
    const { original, at } = finding;

    if (original.message.startsWith(token)) {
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

  return {
    report: { ...report, findings: relevant, ...(report.files && { files }) },
    files: strict ? files : [],
    // An unexplained failure must never become a successful check.
    failed: failed && (!unrelatedFailure || relevant.some(blocks)),
  };
}
