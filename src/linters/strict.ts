import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { API } from "typescript/sync";

import type { Finding } from "../diagnostics.ts";
import type { Comment } from "../engine/model/contract.public.ts";
import { readComments } from "../engine/project/comments.public.ts";
import type { PluginProject } from "../plugin/modules.public.ts";
import { checksDirectives, noInlineConfig, type LinterFinding } from "../linters.ts";
import { directive, incomingDirectives, type DirectivePolicy } from "./directives.ts";
import { pathIn } from "./native.ts";
import type { IncomingReport } from "./report.ts";
import { formatFor, type Format } from "../formats/contract.public.ts";
import { readDocument, mergeComments } from "../formats/read.public.ts";

interface Check extends DirectivePolicy {
  formats: readonly Format[];
  root: string;
  files: readonly string[];
  incoming: readonly IncomingReport[];
  project?: PluginProject | undefined;
  findings: readonly LinterFinding[];
}

// A directive can silence the very rule that would flag it. Inspect the native
// file selection independently and reuse the project's parsed comments when possible.
export function checkDirectives(input: Check) {
  const { root, files, incoming, project, findings, format } = input;
  const directives: Finding[] = [];

  if (!files.length && !incoming.length) return { diagnostics: findings, directives };

  const diagnostics = [...findings];
  using resources = new DisposableStack();
  let api: API | undefined;

  function read(file: string) {
    const path = realpathSync(join(root, file));
    pathIn(root, path);

    return readFileSync(path, "utf8");
  }

  function comments({
    file,
    text,
    script = file,
  }: {
    file: string;
    text: string;
    script?: string;
  }): readonly Comment[] {
    if (!/(?:eslint|oxlint)-(?:disable|enable)|\/\*\s*(?:eslint|global|exported)/.test(text))
      return [];

    api ??= resources.use(new API({ cwd: root, runExternalCode: false }));
    using source = api.createSourceFile(script, text);

    return readComments(source.sourceFile, file);
  }

  const reportsByFile = Map.groupBy(incoming, ({ file }) => file);

  for (const file of new Set([...files, ...reportsByFile.keys()])) {
    if (!checksDirectives(file, input.formats)) continue;

    const reports = reportsByFile.get(file);
    const indexed = project?.modules.get(file)?.comments;

    if (indexed && !indexed.length) continue;

    const component = formatFor(file, input.formats);
    const source = !indexed || (reports && (format === "oxlint" || component)) ? read(file) : "";
    const document =
      component && !indexed ? readDocument({ file, text: source }, component) : undefined;
    const all =
      indexed ??
      (document
        ? mergeComments([
            document.comments,
            ...document.scripts.map((script) =>
              comments({ file, text: document.source(script), script: `${file}.${script.lang}` }),
            ),
          ])
        : comments({ file, text: source }));

    if (!all.length) continue;

    const matches =
      reports &&
      incomingDirectives({
        policy: input,
        comments: all,
        text: source,
        reports,
        component:
          project?.modules.get(file)?.component ??
          (component && document ? { format: component, scripts: document.scripts } : undefined),
      });

    if (matches) {
      for (const { rule, line, column } of matches.unmatched.values()) {
        directives.push({
          rule: noInlineConfig.name,
          at: { file, line, column },
          message: `A suppression hid the incoming "${rule}" report here.`,
          guideline: noInlineConfig.guideline,
        });
      }
    }

    for (const comment of all) {
      if (matches && !matches.selected.has(comment)) continue;

      const name = directive(comment);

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
        diagnostics[native] = { guideline: noInlineConfig.guideline, ...finding };

        if (finding.severity === "error") continue;
      }

      directives.push({
        rule: noInlineConfig.name,
        at: { file, line, column },
        message: `Inline lint directive "${name}" is not allowed.`,
        guideline: noInlineConfig.guideline,
      });
    }
  }

  return { diagnostics, directives };
}
