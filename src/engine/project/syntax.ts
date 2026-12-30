import * as ts from "typescript/ast";
import type { ModuleInput } from "./adapter.ts";

import type { Location, ObjectField, ObjectLiteral, Signature } from "../model/contract.public.ts";
import { readComments } from "./comments.public.ts";
import { createLocalUseReader } from "./local-uses.ts";
import { createGlobalReader } from "./globals.ts";
import { readSignature } from "./signatures.ts";

type Locate = (node: ts.Node) => Location;

function readObject(node: ts.ObjectLiteralExpression, locate: Locate): ObjectLiteral {
  const fields = node.properties.map((field): ObjectField => {
    const fieldName = "name" in field ? field.name : undefined;
    const computed = Boolean(fieldName && ts.isComputedPropertyName(fieldName));
    const key =
      fieldName && ts.isComputedPropertyName(fieldName) ? fieldName.expression : fieldName;
    const identifier = !!key && ts.isIdentifier(key);
    const name =
      key && (identifier || ts.isStringLiteralLikeNode(key) || ts.isNumericLiteral(key))
        ? key.text
        : null;
    const kind = ts.isSpreadAssignment(field)
      ? "spread"
      : ts.isShorthandPropertyAssignment(field)
        ? "shorthand"
        : ts.isPropertyAssignment(field)
          ? "property"
          : ts.isMethodDeclaration(field)
            ? "method"
            : "accessor";

    return { ...locate(field), name, identifier, kind, computed };
  });
  return { ...locate(node), fields };
}

export function createSyntaxReader({
  file,
  source,
  checker,
  valueSymbols,
  locate,
  componentReads,
}: Pick<ModuleInput, "file" | "source" | "checker" | "valueSymbols" | "componentReads"> & {
  locate: Locate;
}) {
  const localUses = createLocalUseReader({ source, valueSymbols, locate, componentReads });
  const globals = createGlobalReader({ valueSymbols, locate });
  const signatures: Signature[] = [];
  const objects: ObjectLiteral[] = [];
  function visit(node: ts.Node) {
    if (ts.isSignatureDeclaration(node)) signatures.push(readSignature({ node, checker, locate }));

    if (ts.isObjectLiteralExpression(node)) objects.push(readObject(node, locate));

    globals.visit(node);
    localUses.visit(node);
  }
  function finish() {
    return {
      directExports: localUses.finish(),
      comments: readComments(source, file),
      signatures,
      objects,
      globals: globals.finish(),
    };
  }

  return { visit, finish };
}
