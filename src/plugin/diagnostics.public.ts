import { handleInvalidPromise } from "../engine/config/sync.public.ts";
import type { NativeContext, ProjectIssue } from "./contract.ts";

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
  context: NativeContext,
  { at, message, guideline, related }: ProjectIssue,
) {
  const start = { line: at.line, column: at.column - 1 };
  const detail =
    guideline === undefined ? message : `${message}${advice}${diagnosticMessage(guideline)}`;
  context.report({ loc: { start, end: start }, message: related ? scopedMessage(detail) : detail });
}

// Native reporters carry no field for a relationship to another file. Only a
// scoped, shared run sets this token. The adapter consumes it before decoding advice.
export function scopedMessage(message: string) {
  return (process.env.BRETELLES_SCOPE_TOKEN ?? "") + message;
}
