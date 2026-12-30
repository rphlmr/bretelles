import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as z from "zod";
import { pathIn, type NativeReport } from "./adapter.public.ts";

const Span = z.object({
  line: z.number().int().positive(),
  column: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
const Report = z.object({
  number_of_files: z.number().int().positive(),
  diagnostics: z.array(
    z.looseObject({
      filename: z.string().min(1),
      message: z.string().min(1),
      code: z.string().nullish(),
      severity: z.enum(["error", "warning"]),
      help: z.string().nullish(),
      labels: z.array(z.looseObject({ span: Span.loose() })),
    }),
  ),
});

export function canonical(name: string) {
  return name
    .replace(/^eslint\//, "")
    .replace(/^jsx_a11y\//, "jsx-a11y/")
    .replace(/^react_perf\//, "react-perf/");
}

function ruleName(code: string) {
  const match = /^(.+)\(([^()]+)\)$/.exec(code);
  return canonical(match ? `${match[1]}/${match[2]}` : code);
}

/** Oxlint uses UTF-8 byte columns. Bretelles and TypeScript use UTF-16 code units. */
function locations(root: string) {
  const contents = new Map<string, Buffer>();
  return (filename: string, span: z.output<typeof Span>) => {
    const file = pathIn(root, filename);
    const { column, line, offset } = span;

    if (column === 1) return { file, line, column };

    let text = contents.get(file);

    if (!text) {
      text = readFileSync(join(root, file));
      contents.set(file, text);
    }

    const before = text.toString("utf8", offset - column + 1, offset);

    return { file, line, column: before.length + 1 };
  };
}

export function oxlintReport(input: unknown, root: string): NativeReport {
  const report = Report.parse(input);
  const locate = locations(root);

  return {
    format: "oxlint",
    checked: report.number_of_files,
    findings: report.diagnostics.map((original) => {
      const span = original.labels[0]?.span;

      if (!span)
        throw new Error(
          `Oxlint reported a diagnostic without a location in ${original.filename}: ${original.message}`,
        );

      return {
        rule: original.code ? ruleName(original.code) : null,
        at: locate(original.filename, span),
        severity: original.severity,
        original,
      };
    }),
  };
}
