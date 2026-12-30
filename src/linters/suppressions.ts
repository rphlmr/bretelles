import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ConfigCommentParser } from "@eslint/plugin-kit";
import { API } from "typescript/sync";

import type { Finding } from "../diagnostics.ts";
import type { Comment } from "../engine/model/contract.public.ts";
import { readComments } from "../engine/project/comments.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { noLintDisable, type LinterFinding } from "../linters.ts";
import { pathIn } from "./native.ts";
import type { HiddenReport, NativeReport } from "./report.ts";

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

function directive(comment: Comment, format: NativeReport["format"]) {
  const text = comment.text.trimStart();

  const name = /^(?:eslint|oxlint)-disable(?:-next-line|-line)?(?=$|[\s,])/.exec(text)?.[0];

  if (format === "eslint") {
    if (name?.startsWith("oxlint")) return;

    if (comment.kind === "block" && /^eslint\s/.test(text) && disablesRule(text)) return "eslint";
  }

  return name;
}

interface Check {
  root: string;
  format: NativeReport["format"];
  files: readonly string[];
  hidden: readonly HiddenReport[];
  project?: PluginProject | undefined;
  findings: readonly LinterFinding[];
}

// Only attribute a directive after the host has filtered an actual incoming report.
// In particular, a candidate file may also contain unrelated or unused disables.
function suppresses(
  comment: Comment,
  { format, report }: { format: NativeReport["format"]; report: HiddenReport },
) {
  const name = directive(comment, format);

  if (!name || name === "eslint") return false;

  const { line, column, rule } = report;

  if (name.endsWith("-next-line")) {
    if (line !== comment.line + comment.text.split(/\r\n|[\n\r\u2028\u2029]/u).length) return false;
  } else if (name.endsWith("-line")) {
    if (line !== comment.line) return false;
  } else if (
    (format === "eslint" && comment.kind === "line") ||
    comment.line > line ||
    (comment.line === line && comment.column >= column)
  )
    return false;

  const value = parser.parseDirective(comment.text)?.value;

  if (value === undefined) return false;

  const names = parser.parseListConfig(value);

  return !Object.keys(names).length || Object.hasOwn(names, rule);
}

// A directive can silence the very rule that would flag it. Inspect the native
// file selection independently and reuse the project's parsed comments when possible.
export function checkSuppressions({ root, files, hidden, project, findings, format }: Check) {
  const suppressions: Finding[] = [];

  if (!files.length && !hidden.length) return { diagnostics: findings, suppressions };

  const diagnostics = [...findings];
  using resources = new DisposableStack();
  let api: API | undefined;

  function comments(file: string): readonly Comment[] {
    const indexed = project?.modules.get(file)?.comments;

    if (indexed) return indexed;

    const path = realpathSync(join(root, file));

    pathIn(root, path);

    const text = readFileSync(path, "utf8");

    if (!/(?:eslint|oxlint)-disable|\/\*\s*eslint\s/.test(text)) return [];

    api ??= resources.use(new API({ cwd: root, runExternalCode: false }));
    using source = api.createSourceFile(file, text);

    return readComments(source.sourceFile, file);
  }

  const incoming = Map.groupBy(hidden, ({ file }) => file);

  for (const file of new Set([...files, ...incoming.keys()])) {
    if (!/\.[cm]?[jt]sx?$/i.test(file)) continue;

    const all = comments(file);
    const reports = incoming.get(file);
    const selected =
      reports &&
      new Set(
        reports.map((report) => all.findLast((comment) => suppresses(comment, { format, report }))),
      );

    for (const comment of all) {
      if (selected && !selected.has(comment)) continue;

      const name = directive(comment, format);

      if (!name) continue;

      // Some rules point at the comment delimiters, others at the directive itself.
      const { line, column, text } = comment;
      const last = column + 2 + text.length - text.trimStart().length + name.length;
      const native = findings.findIndex(
        ({ at, rule, original }) =>
          at.file === file &&
          at.line === line &&
          at.column >= column &&
          at.column <= last &&
          (rule === "no-warning-comments" ||
            rule === "unicorn/no-abusive-eslint-disable" ||
            rule === "suppressions/unused" ||
            /^Unused (?:eslint|oxlint)-disable directive/.test(original.message)),
      );
      const finding = findings[native];

      if (finding) {
        diagnostics[native] = { guideline: noLintDisable.guideline, ...finding };

        if (finding.severity === "error") continue;
      }

      suppressions.push({
        rule: noLintDisable.name,
        at: { file, line, column },
        message:
          name === "eslint"
            ? "An inline ESLint configuration turns off a rule."
            : `Found a suppression directive (${name}).`,
        guideline: noLintDisable.guideline,
      });
    }
  }

  return { diagnostics, suppressions };
}
