import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { API } from "typescript/sync";

import type { Finding } from "../diagnostics.ts";
import type { Comment } from "../engine/model/contract.public.ts";
import { readComments } from "../engine/project/comments.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { noLintDisable, type LinterFinding } from "../linters.ts";
import { pathIn } from "./native.ts";
import type { NativeReport } from "./report.ts";

function directive(comment: Comment, format: NativeReport["format"]) {
  const text = comment.text.trimStart();

  const name = /^(?:eslint|oxlint)-disable(?:-next-line|-line)?(?=$|[\s,])/.exec(text)?.[0];

  if (format === "eslint") {
    if (name?.startsWith("oxlint")) return;

    // ESLint also accepts file-wide rule configuration in a block comment.
    if (comment.kind === "block" && /^eslint\s/.test(text)) {
      const [settings] = text.slice(6).split(/\s+--\s+/, 1);

      if (
        /(?:^|,)\s*["']?[\w@./-]+["']?\s*:\s*(?:\[\s*)?(?:["']off["']|off|0)(?=\s*(?:,|\]|$))/.test(
          settings ?? "",
        )
      )
        return "eslint";
    }
  }

  return name;
}

interface Check {
  root: string;
  format: NativeReport["format"];
  files: readonly string[];
  project?: PluginProject | undefined;
  findings: readonly LinterFinding[];
}

// A directive can silence the very rule that would flag it. Inspect the native
// file selection independently and reuse the project's parsed comments when possible.
export function checkSuppressions({ root, files, project, findings, format }: Check) {
  const suppressions: Finding[] = [];

  if (!files.length) return { diagnostics: findings, suppressions };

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

  for (const file of new Set(files)) {
    if (!/\.[cm]?[jt]sx?$/i.test(file)) continue;

    for (const comment of comments(file)) {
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
