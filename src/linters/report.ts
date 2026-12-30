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
  accepts: ((file: string) => boolean) | undefined;
  denyWarnings: boolean;
  failed: boolean;
}

/** Keep host diagnostics in scope, plus cross-file findings marked by the native plugin. */
export function focusReport(input: Selection) {
  const { report, strict, token, denyWarnings, failed } = input;
  const { accepts } = input;
  const checkedFiles = selectedFiles({
    ...input,
    inventory: accepts ? input.inventory.filter(accepts) : input.inventory,
    requireAll: !accepts,
  });
  const relevant: NativeFinding[] = [];
  const blocks = ({ severity }: NativeFinding) =>
    severity === "error" || (severity === "warning" && denyWarnings);
  let unrelatedFailure = false;

  for (const finding of report.findings) {
    const { original, at } = finding;

    if (token && original.message.startsWith(token) && (!accepts || accepts(at.file))) {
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
    checkedFiles: files,
    // Visiting more candidates is an implementation detail. Only actual
    // incoming diagnostics extend the user's selection for discovery.
    inspected: [...new Set([...files, ...relevant.map((finding) => finding.at.file)])],
    // An unexplained failure must never become a successful check.
    failed: failed && (!unrelatedFailure || relevant.some(blocks)),
  };
}
