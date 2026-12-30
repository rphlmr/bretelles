import * as ts from "typescript/ast";
import type { Comment } from "../model/contract.public.ts";

/** Source comments with one-based locations. Strings and JSX text are excluded. */
export function readComments(source: ts.SourceFile, file: string) {
  const comments: Comment[] = [];
  const text = source.text;
  let end = 0;

  // Ask the parser about each possible start. Strings, JSX text and template literals are not trivia.
  // Match just the first slash so that the end of one block cannot consume
  // the start of an adjacent block or line comment.
  for (const match of text.matchAll(/\/(?=[/*])/g)) {
    if (match.index < end) continue;

    const token = ts.getTokenAtPosition(source, match.index);

    if (ts.isJsxText(token)) continue;

    const ranges = [
      ...(ts.getLeadingCommentRanges(text, token.pos) ?? []),
      ...(ts.getTrailingCommentRanges(text, token.pos) ?? []),
    ];
    const range = ranges.find((item) => item.pos === match.index);

    if (!range) continue;

    end = range.end;
    const block = range.kind === ts.SyntaxKind.MultiLineCommentTrivia;
    const { line, character } = source.getLineAndCharacterOfPosition(range.pos);
    comments.push({
      file,
      line: line + 1,
      column: character + 1,
      kind: block ? "block" : "line",
      text: text.slice(range.pos + 2, range.end - (block ? 2 : 0)),
    });
  }

  return comments;
}
