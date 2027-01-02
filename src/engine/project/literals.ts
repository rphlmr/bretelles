import { characterEntitiesHtml4 } from "character-entities-html4";
import * as ts from "typescript/ast";

// JSX uses the XHTML names and literal Unicode code points, including C1 characters.
// Decode a single pass so the value of &amp;lt; remains &lt;.
function decodeAttribute(text: string): string {
  return text.replace(
    /&(#x[\da-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/gu,
    (entity: string, key: string) => {
      if (key.startsWith("#")) {
        const point = key.startsWith("#x")
          ? Number.parseInt(key.slice(2), 16)
          : Number(key.slice(1));
        return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
      }
      if (key === "apos") return "'";
      return Object.hasOwn(characterEntitiesHtml4, key)
        ? (characterEntitiesHtml4[key] ?? entity)
        : entity;
    },
  );
}

function isDirective(node: ts.StringLiteral) {
  const statement = node.parent;
  if (!ts.isExpressionStatement(statement)) return false;
  const body = statement.parent;
  if (!ts.isSourceFile(body) && !(ts.isBlock(body) && ts.isFunctionLike(body.parent))) return false;
  for (const item of body.statements) {
    if (item === statement) return true;
    if (!ts.isExpressionStatement(item) || !ts.isStringLiteral(item.expression)) break;
  }
  return false;
}

/** Only an attribute's direct literal is JSX text. Strings inside braces use JavaScript escapes. */
export function literalValue(
  node: ts.StringLiteralLikeNode | ts.TemplateExpression | ts.TemplateLiteralTypeNode,
  source: ts.SourceFile,
) {
  if (ts.isStringLiteral(node)) {
    if (isDirective(node)) return undefined;
    if (ts.isJsxAttribute(node.parent)) return decodeAttribute(node.getText(source).slice(1, -1));
  }
  const token = ts.isStringLiteralLikeNode(node) ? node : node.head;
  if (ts.isTemplateHead(token) && token.templateFlags & ts.TokenFlags.ContainsInvalidEscape) {
    return undefined;
  }
  // The sync AST omits flags on substitution-free tags and can drop a leading
  // byte order mark in decoded text. Ask the TS scanner only for those tokens.
  const start = token.getStart(source);
  const first = source.text[start + 1];
  if (
    first === "\uFEFF" ||
    first === "\\" ||
    (ts.isTaggedTemplateExpression(node.parent) && token.text.includes("\\"))
  ) {
    const scanner = ts.createScanner(
      true,
      ts.LanguageVariant.Standard,
      source.text,
      start,
      token.end - start,
    );
    scanner.scan();
    return scanner.getTokenFlags() & ts.TokenFlags.ContainsInvalidEscape
      ? undefined
      : scanner.getTokenValue();
  }
  return token.text;
}
