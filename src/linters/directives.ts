import { ConfigCommentParser } from "@eslint/plugin-kit";
import type { Comment } from "../engine/model/contract.public.ts";
import type { HiddenReport, NativeReport } from "./report.ts";

type Format = NativeReport["format"];
const parser = new ConfigCommentParser();

function disablesRule(text: string) {
  const parsed = parser.parseDirective(text);

  if (parsed?.label !== "eslint") return false;

  // Use ESLint's comment grammar, including comma-free settings and justifications.
  const result = parser.parseJSONLikeConfig(parsed.value);

  return (
    result.ok &&
    Object.values(result.config).some((setting) => {
      const level = Array.isArray(setting) ? setting[0] : setting;
      return level === 0 || level === "off";
    })
  );
}

export function directive(comment: Comment, format: Format) {
  const text = comment.text.trimStart();

  if (format === "eslint") {
    if (text.startsWith("oxlint")) return;

    if (comment.kind === "block" && /^eslint\s/.test(text) && disablesRule(text)) return "eslint";
  }

  return /^(?:eslint|oxlint)-disable(?:-next-line|-line)?(?=$|[\s,])/.exec(text)?.[0];
}

// The Oxlint visitor counts JavaScript line breaks. Its disable directives use LF.
function physicalLines(text: string) {
  if (!/[\u2028\u2029]|\r(?!\n)/u.test(text)) return (line: number) => line;

  const lines = [0, 1];
  let physical = 1;

  for (const [separator] of text.matchAll(/\r\n|[\n\r\u2028\u2029]/gu)) {
    if (separator.endsWith("\n")) physical++;

    lines.push(physical);
  }

  return (line: number) => lines[line] ?? line;
}

function parse(comment: Comment, format: Format) {
  const text = comment.text.trimStart();
  const name = /^(?:eslint|oxlint)-(?:disable(?:-next-line|-line)?|enable)(?=$|\s)/.exec(text)?.[0];

  if (!name || (format === "eslint" && name.startsWith("oxlint"))) return;

  const ids =
    format === "oxlint"
      ? (text
          .slice(name.length)
          .split("--", 1)[0]
          ?.split(/[\s,]+/u)
          .filter(Boolean) ?? [])
      : Object.keys(parser.parseListConfig(parser.parseDirective(text)?.value ?? ""));
  const end = comment.line + comment.text.split(/\r\n|[\r\n\u2028\u2029]/u).length - 1;

  return { comment, name, ids, end };
}

/** Attribute a report already filtered by the host. A nearby unused directive is insufficient. */
export function incomingDirectives(input: {
  format: Format;
  comments: readonly Comment[];
  reports: readonly HiddenReport[];
  text: string;
}) {
  const { format, comments, reports, text } = input;
  const entries = comments.map((comment) => parse(comment, format)).filter((entry) => !!entry);
  const lineOf = format === "oxlint" ? physicalLines(text) : (line: number) => line;
  const selected = new Set<Comment>();
  const unmatched = new Map<string, HiddenReport>();

  for (const report of reports) {
    const { rule, line, column } = report;
    let global: Comment | undefined;
    let specific: Comment | undefined;
    let single: Comment | undefined;

    for (const { comment, name, ids, end } of entries) {
      if (ids.length && !ids.includes(rule)) continue;

      const before = comment.line < line || (comment.line === line && comment.column < column);
      const distance = lineOf(line) - lineOf(end);

      if (name.endsWith("-next-line")) {
        if (before && (distance === 1 || (format === "oxlint" && distance === 0))) single = comment;
      } else if (name.endsWith("-line")) {
        if (distance === 0 && (format === "eslint" || !before)) single = comment;
      } else if (before && (format === "oxlint" || comment.kind === "block")) {
        const active = name.endsWith("-enable") ? undefined : comment;

        if (!ids.length || format === "eslint") global = active;
        else specific = active;
      }
    }

    const match = single ?? specific ?? global;

    if (match) selected.add(match);
    else if (format === "eslint" || entries.some(({ name }) => !name.endsWith("-enable")))
      unmatched.set(JSON.stringify([rule, line, column]), report);
  }

  return { selected, unmatched };
}
