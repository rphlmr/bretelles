import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { API } from "typescript/sync";

import type { Finding } from "../diagnostics.ts";
import type { Comment } from "../engine/model/contract.public.ts";
import { readComments } from "../engine/project/comments.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { checksDirectives, noLintDisable, type LinterFinding } from "../linters.ts";
import { directive, incomingDirectives } from "./directives.ts";
import { pathIn } from "./native.ts";
import type { HiddenReport, NativeReport } from "./report.ts";

interface Check {
  root: string;
  format: NativeReport["format"];
  files: readonly string[];
  hidden: readonly HiddenReport[];
  project?: PluginProject | undefined;
  findings: readonly LinterFinding[];
}

// A directive can silence the very rule that would flag it. Inspect the native
// file selection independently and reuse the project's parsed comments when possible.
export function checkSuppressions({ root, files, hidden, project, findings, format }: Check) {
  const suppressions: Finding[] = [];

  if (!files.length && !hidden.length) return { diagnostics: findings, suppressions };

  const diagnostics = [...findings];
  using resources = new DisposableStack();
  let api: API | undefined;

  function read(file: string) {
    const path = realpathSync(join(root, file));
    pathIn(root, path);

    return readFileSync(path, "utf8");
  }

  function comments(file: string, text: string): readonly Comment[] {
    if (!/(?:eslint|oxlint)-disable|\/\*\s*eslint\s/.test(text)) return [];

    api ??= resources.use(new API({ cwd: root, runExternalCode: false }));
    using source = api.createSourceFile(file, text);

    return readComments(source.sourceFile, file);
  }

  const incoming = Map.groupBy(hidden, ({ file }) => file);

  for (const file of new Set([...files, ...incoming.keys()])) {
    if (!checksDirectives(file)) continue;

    const reports = incoming.get(file);
    const indexed = project?.modules.get(file)?.comments;
    const source = !indexed || (reports && format === "oxlint") ? read(file) : "";
    const all = indexed ?? comments(file, source);
    const matches = reports && incomingDirectives({ format, comments: all, text: source, reports });

    if (matches) {
      for (const { rule, line, column } of matches.unmatched.values()) {
        suppressions.push({
          rule: noLintDisable.name,
          at: { file, line, column },
          message: `A suppression hid the incoming "${rule}" report here.`,
          guideline: noLintDisable.guideline,
        });
      }
    }

    for (const comment of all) {
      if (matches && !matches.selected.has(comment)) continue;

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
