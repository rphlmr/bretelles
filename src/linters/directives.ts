import { ConfigCommentParser } from "@eslint/plugin-kit";
import type { Comment } from "../engine/model/contract.public.ts";
import type { IncomingReport, NativeReport } from "./report.ts";
import {
  componentText,
  containsOffset,
  positions,
  type Span,
} from "../formats/positions.public.ts";

export interface DirectivePolicy {
  format: NativeReport["format"];
  respectEslintDisableDirectives: boolean;
}

const parser = new ConfigCommentParser();

// Treat inline configuration as a project convention, regardless of which
// adapter checks this file. Prose such as "// global state" is not a directive.
export function directive(comment: Comment) {
  const text = comment.text.trimStart();
  const toggle = /^(?:eslint|oxlint)-(?:disable(?:-next-line|-line)?|enable)(?=$|\s)/.exec(
    text,
  )?.[0];

  if (toggle) return toggle;

  if (comment.kind !== "block") return;

  return /^(?:eslint(?:-env)?|globals?|exported)(?=$|\s)/.exec(text)?.[0];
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

// An importer's directives can affect an incoming report only if its host
// understands them. A directive for a different linter cannot cancel one here.
function parse(comment: Comment, policy: DirectivePolicy) {
  const name = directive(comment);

  if (!name) return;

  const text = comment.text.trimStart();
  const toggle = name.includes("-disable") || name.endsWith("-enable");
  let ids: string[];

  if (policy.format === "eslint") {
    if (name.startsWith("oxlint") || (comment.kind === "line" && !name.endsWith("-line"))) return;

    const parsed = parser.parseDirective(text);

    if (!parsed) return;

    if (name === "eslint") {
      const result = parser.parseJSONLikeConfig(parsed.value);

      if (!result.ok) return;

      ids = Object.keys(result.config);
    } else if (toggle) {
      ids = Object.keys(parser.parseListConfig(parsed.value));
    } else return;
  } else {
    if (!toggle || (!policy.respectEslintDisableDirectives && name.startsWith("eslint"))) return;

    ids =
      text
        .slice(name.length)
        .split("--", 1)[0]
        ?.split(/[\s,]+/u)
        .filter(Boolean) ?? [];
  }

  const end = comment.line + comment.text.split(/\r\n|[\r\n\u2028\u2029]/u).length - 1;

  return { comment, name, ids, end };
}

/** Only a directive targeting an incoming report can extend a strict check. */
export function incomingDirectives(input: {
  policy: DirectivePolicy;
  comments: readonly Comment[];
  reports: readonly IncomingReport[];
  text: string;
  component?: { format?: string; scripts: readonly Span[] } | undefined;
}) {
  const { policy, comments, reports, text } = input;
  const { format } = policy;
  const entries = comments.map((comment) => parse(comment, policy)).filter((entry) => !!entry);
  const lineOf = format === "oxlint" ? physicalLines(text) : (line: number) => line;
  const selected = new Set<Comment>();
  const unmatched = new Map<string, IncomingReport>();
  const layout = input.component;
  const document = layout && componentText(text);
  const coordinates = layout && positions(document ?? "");
  function block(at: { line: number; column: number }) {
    if (!coordinates || !layout) return;

    const offset = coordinates.offset(at);

    return layout.scripts.find((script) => containsOffset(script, offset));
  }

  for (const report of reports) {
    const { rule, line, column } = report;
    const region = block(report);
    let global: Comment | undefined;
    let specific: Comment | undefined;
    let single: Comment | undefined;

    for (const { comment, name, ids, end } of entries) {
      // Vue and Svelte processors can suppress a script from the HTML
      // before its tag. Only cross that boundary for a genuinely hidden report.
      if (
        layout &&
        block(comment) !== region &&
        !(
          (layout.format === "vue" || layout.format === "svelte") &&
          format === "eslint" &&
          report.hidden &&
          coordinates &&
          document?.startsWith("<!--", coordinates.offset(comment))
        )
      )
        continue;

      if (name === "eslint") {
        if (ids.includes(rule)) selected.add(comment);

        continue;
      }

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
    else if (report.hidden && entries.some(({ name }) => name.includes("-disable")))
      unmatched.set(JSON.stringify([rule, line, column]), report);
  }

  return { selected, unmatched };
}
