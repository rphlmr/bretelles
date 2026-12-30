import * as z from "zod";
import { pathIn, type NativeReport } from "./adapter.public.ts";

const Report = z.array(
  z.object({
    filePath: z.string().min(1),
    suppressedMessages: z
      .array(
        z.object({
          ruleId: z.string().nullable(),
          message: z.string(),
          line: z.number().optional(),
          column: z.number().optional(),
          suppressions: z.array(z.object({ kind: z.string() })).optional(),
        }),
      )
      .optional(),
    messages: z.array(
      z.looseObject({
        ruleId: z.string().min(1).nullable(),
        severity: z.union([z.literal(1), z.literal(2)]),
        message: z.string().min(1),
        line: z.number().int().positive().optional(),
        column: z.number().int().positive().optional(),
      }),
    ),
  }),
);

export function eslintReport(input: unknown, root: string): NativeReport {
  const files = Report.parse(input).map(({ filePath, messages, suppressedMessages }) => ({
    file: pathIn(root, filePath),
    messages,
    suppressedMessages,
  }));
  return {
    format: "eslint",
    suppressed: files.flatMap(({ file, suppressedMessages }) =>
      (suppressedMessages ?? []).flatMap(({ ruleId, message, line, column, suppressions }) =>
        ruleId && line && column && suppressions?.some(({ kind }) => kind === "directive")
          ? [{ file, rule: ruleId, message, line, column }]
          : [],
      ),
    ),
    checked: files.length,
    files: files
      .filter(
        ({ messages }) =>
          !messages.some(
            ({ ruleId, message }) => ruleId === null && message.startsWith("File ignored"),
          ),
      )
      .map(({ file }) => file),
    findings: files.flatMap(({ file, messages }) => {
      return messages.map((original) => ({
        rule: original.ruleId,
        // A file-level diagnostic (for example an ignored file) has no source span.
        at: { file, line: original.line ?? 1, column: original.column ?? 1 },
        severity: original.severity === 2 ? ("error" as const) : ("warning" as const),
        original,
      }));
    }),
  };
}
