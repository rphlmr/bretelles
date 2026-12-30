import { defineRule as defineOxlintRule, type ESTree } from "@oxlint/plugins";
import { defineRules } from "../src/plugin.ts";

type FunctionKind = (ESTree.Function | ESTree.ArrowFunctionExpression)["type"];

const functions: ReadonlySet<ESTree.Node["type"]> = new Set<FunctionKind>([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

// The padding rule already separates a control statement from the following return.
const controls = new Set<ESTree.Statement["type"]>([
  "IfStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "SwitchStatement",
  "TryStatement",
]);

const finalReturn = defineOxlintRule({
  meta: { type: "layout", fixable: "whitespace", schema: [] },
  create({ sourceCode, report }) {
    return {
      BlockStatement({ parent, body }) {
        if (body.length <= 2 || !functions.has(parent.type)) {
          return;
        }

        const last = body.at(-1);
        const previous = body.at(-2);

        if (last?.type !== "ReturnStatement" || !previous || controls.has(previous.type)) {
          return;
        }

        // Separate the return and its leading comments as a unit. A trailing comment
        // belongs to the preceding statement. Empty lines inside a comment do not count.
        let end = previous.loc.end.line;
        let split: number | undefined;

        for (const token of [...sourceCode.getCommentsBefore(last), last]) {
          const { line, column } = token.loc.start;

          if (line > end + 1) {
            return;
          }

          if (line > end) {
            split ??= token.range[0] - column;
          }

          end = token.loc.end.line;
        }

        report({
          node: last,
          message: "Expected a blank line before the final return.",
          fix(fixer) {
            const eol = sourceCode.text.includes("\r\n") ? "\r\n" : "\n";

            if (split !== undefined) {
              return fixer.insertTextBeforeRange([split, split], eol);
            }

            return fixer.insertTextBefore(last, eol.repeat(2));
          },
        });
      },
    };
  },
});

export const layoutRules = defineRules({
  "final-return": {
    guideline:
      "In functions with more than two statements, separate the final return and its comments from the preceding work with a blank line.",
    relatedFiles: [],
    rule: finalReturn,
  },
});
