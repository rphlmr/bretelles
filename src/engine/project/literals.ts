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

/** Only an attribute's direct literal is JSX text. Strings inside braces use JavaScript escapes. */
export function literalValue(
  node: ts.StringLiteralLikeNode | ts.TemplateExpression,
  source: ts.SourceFile,
) {
  if (ts.isStringLiteral(node)) {
    return ts.isJsxAttribute(node.parent) && node.text.includes("&")
      ? decodeAttribute(node.text)
      : node.text;
  }
  if (ts.isTemplateExpression(node)) {
    return node.head.templateFlags & ts.TokenFlags.ContainsInvalidEscape
      ? undefined
      : node.head.text;
  }

  // The sync AST omits templateFlags on a template without substitutions. Only a
  // tagged literal can legally contain an invalid escape with no cooked value.
  if (ts.isTaggedTemplateExpression(node.parent) && node.text.includes("\\")) {
    const scanner = ts.createScanner(true, ts.LanguageVariant.Standard, node.getText(source));
    scanner.scan();
    if (scanner.getTokenFlags() & ts.TokenFlags.ContainsInvalidEscape) return undefined;
  }
  return node.text;
}
