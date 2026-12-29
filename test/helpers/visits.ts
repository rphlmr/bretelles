import assert from "node:assert/strict";
import { join } from "node:path";
import { readProject, type Finding, type Project, type ScanOptions } from "../../src/index.ts";
import { definePlugin, type PluginRule, type SyntaxNode } from "../../src/plugin.ts";
import { projectAdvice } from "../../src/plugin/diagnostics.public.ts";

// Only simulate Program callbacks for indexed checks. Native parser, activation,
// severity and location behavior are covered by the real linter fixtures.
export function visitPrograms(project: Project, rules: readonly PluginRule[]) {
  const plugin = definePlugin({ name: "app", rules, project: () => project });
  const findings: Finding[] = [];

  for (const file of project.files) {
    const node: SyntaxNode = { type: "Program" };
    const visitors = Object.entries(plugin.rules).map(([rule, definition]) => {
      const guide = plugin.guidelines[`app/${rule}`];
      assert.ok(guide);

      return definition.create({
        cwd: project.root,
        filename: join(project.root, file),
        sourceCode: {},
        report(issue) {
          assert.ok("loc" in issue);
          const { line, column } = issue.loc.start;

          findings.push({
            rule,
            at: { file, line, column: column + 1 },
            ...projectAdvice(issue.message, guide.guideline),
          });
        },
      });
    });

    for (const visit of visitors) visit.Program?.(node);

    for (const visit of visitors) visit["Program:exit"]?.(node);
  }

  return findings;
}

export function visitFixture(rules: readonly PluginRule[], options: ScanOptions) {
  return visitPrograms(readProject(options), rules);
}
