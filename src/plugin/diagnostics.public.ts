import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { handleInvalidPromise } from "../engine/config/sync.public.ts";
import type { NativeContext, PluginFile, Position, ProjectIssue } from "./contract.ts";
import { componentMessage, componentVisit } from "./component.ts";

export function diagnosticMessage(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value;

  handleInvalidPromise(value);
  throw new TypeError("Expected a non-empty diagnostic message.");
}

// A native report has only a message. Keep additional advice readable in the linter too.
const advice = "\nBretelles · ";

/** Only decode the explicit suffix on a diagnostic with a mapped rule. */
export function projectAdvice(message: string, guideline: string) {
  const offset = message.indexOf(advice);

  if (offset < 0) return { message, guideline };

  const detail = message.slice(offset + advice.length);

  if (!detail.trim() || !message.slice(0, offset).trim()) return { message, guideline };

  return {
    message: message.slice(0, offset),
    guideline: detail === guideline ? guideline : `${guideline}\n${detail}`,
  };
}

/** Convert the project’s one-based location to the native context’s zero-based column. */
export function reportAt(
  { context, input }: { context: NativeContext; input: PluginFile },
  { at, message, guideline, related }: ProjectIssue,
) {
  const visit = componentVisit(input);
  const original = { line: at.line, column: at.column - 1 };
  const anchor = at.line === 1 && at.column === 1;
  const start = !visit || (anchor && visit.fileStart) ? original : visit.local(at);

  if (!start) return;

  const detail =
    guideline === undefined ? message : `${message}${advice}${diagnosticMessage(guideline)}`;
  const nativeMessage = related
    ? scopedMessage(context, {
        file: at.file,
        start: original,
        message: detail,
        component: !!visit,
      })
    : detail;
  context.report({
    loc: { start, end: start },
    message: visit
      ? componentMessage({ visit, context, at, message: nativeMessage })
      : nativeMessage,
  });
}

// Oxlint drops suppressed messages from its report. Keep only the coordinates
// of incoming reports that a directive could hide, before the host filters them.
export function scopedMessage(
  context: NativeContext,
  {
    file,
    start,
    message,
    component,
  }: { file: string; start: Position | undefined; message: string; component?: boolean },
) {
  const token = process.env.BRETELLES_SCOPE_TOKEN;
  const trace = process.env.BRETELLES_INCOMING_REPORTS;

  if (token && trace && context.id && start) {
    const source = context.sourceCode;

    if (
      component ||
      ("text" in source &&
        typeof source.text === "string" &&
        /(?:eslint|oxlint)-disable/.test(source.text))
    ) {
      // Host JSON may use different line breaks and byte columns from the visitor.
      const report = {
        id: randomUUID(),
        file,
        rule: context.id,
        line: start.line,
        column: start.column + 1,
      };
      appendFileSync(trace, `${JSON.stringify(report)}\n`, { mode: 0o600 });

      return token + report.id + message;
    }
  }

  return (token ?? "") + message;
}
