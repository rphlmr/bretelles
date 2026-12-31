import { SymbolFlags, type Checker, type Type } from "typescript/sync";
import * as ts from "typescript/ast";

import type { Location } from "../model/contract.ts";
import { getCalleeOrigin } from "./origins.ts";
import type { Signature, SyntaxRequest } from "../rules/contract.ts";

function getName(node: ts.SignatureDeclaration) {
  if ("name" in node && node.name && ts.isIdentifier(node.name)) {
    return node.name.text;
  }

  const parent = node.parent;

  if (
    (ts.isTypeAliasDeclaration(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertySignatureDeclaration(parent) ||
      ts.isPropertyDeclaration(parent)) &&
    ts.isIdentifier(parent.name)
  ) {
    return parent.name.text;
  }

  return ts.isConstructorDeclaration(node) ? "constructor" : "callback";
}

function getInterface(node: ts.SignatureDeclaration) {
  if (
    ts.isFunctionTypeNode(node) ||
    ts.isConstructorTypeNode(node) ||
    ts.isMethodSignatureDeclaration(node) ||
    ts.isCallSignatureDeclaration(node) ||
    ts.isConstructSignatureDeclaration(node)
  ) {
    for (let cursor = node.parent; !ts.isSourceFile(cursor); cursor = cursor.parent) {
      if (ts.isInterfaceDeclaration(cursor)) {
        return cursor.name.text;
      }
    }
  }

  return null;
}

function isIndexed(type: ts.TypeNode) {
  return (
    ts.isIndexedAccessTypeNode(type) ||
    (ts.isTypeReferenceNode(type) &&
      ts.isIdentifier(type.typeName) &&
      type.typeName.text === "NonNullable" &&
      type.typeArguments?.[0] &&
      ts.isIndexedAccessTypeNode(type.typeArguments[0]))
  );
}

function getSignatureContext(node: ts.SignatureDeclaration): Signature["context"] {
  const parent = node.parent;

  if (
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    parent.arguments?.some((item) => item === node)
  ) {
    return "callback";
  }

  if (
    (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)) &&
    node.parameters.some((parameter) => parameter.modifiers?.some(ts.isDecorator))
  ) {
    return "decorated";
  }

  if (
    ts.isVariableDeclaration(parent) &&
    parent.initializer === node &&
    parent.type &&
    (ts.isTypeQueryNode(parent.type) || isIndexed(parent.type))
  ) {
    return "annotated";
  }

  if (ts.isFunctionTypeNode(node) && node.parameters.length === 3) {
    const type = node.parameters[2]?.type;

    if (
      type &&
      ts.isTypeReferenceNode(type) &&
      ts.isIdentifier(type.typeName) &&
      type.typeName.text === "TypedPropertyDescriptor"
    ) {
      return "descriptor";
    }
  }

  return "local";
}

function getOptions(node: ts.SignatureDeclaration, checker: Checker): Signature["options"] {
  const field = ts.isPropertyAssignment(node.parent) ? node.parent : node;
  const object = field.parent;

  if (
    !ts.isObjectLiteralExpression(object) ||
    !ts.isNewExpression(object.parent) ||
    !("name" in field) ||
    !field.name ||
    !(ts.isIdentifier(field.name) || ts.isStringLiteralLikeNode(field.name))
  ) {
    return null;
  }

  const argument = object.parent.arguments?.indexOf(object) ?? -1;
  const callee = object.parent.expression;

  if (argument < 0 || !ts.isIdentifier(callee)) {
    return null;
  }

  const origin = getCalleeOrigin(callee, checker);
  return (
    origin && {
      constructorName: origin.name,
      module: origin.module,
      argument,
      property: field.name.text,
    }
  );
}

/** Resolve aliases and imported option records. A callable, tuple or scalar is still positional. */
function isOptionsRecord(type: Type, checker: Checker): boolean {
  if (type.isTypeParameter()) {
    const constraint = checker.getBaseConstraintOfType(type);
    return !!constraint && constraint !== type && isOptionsRecord(constraint, checker);
  }
  if (type.isUnionType() || type.isIntersectionType()) {
    return type.getTypes().every((part) => isOptionsRecord(part, checker));
  }
  if (
    !type.isObjectType() ||
    (type.getSymbol()?.flags ?? 0) & SymbolFlags.Class ||
    type.isTupleType() ||
    checker.isArrayType(type) ||
    type.getCallSignatures().length ||
    type.getConstructSignatures().length
  )
    return false;
  const fields = type.getProperties();
  return fields.length > 0 && fields.every(({ flags }) => (flags & SymbolFlags.Property) !== 0);
}

function optionalInput(node: ts.SignatureDeclaration, checker: Checker) {
  for (const parameter of node.parameters) {
    if (!parameter.questionToken && !parameter.initializer) continue;
    if (ts.isObjectBindingPattern(parameter.name)) continue;
    if (parameter.initializer && !checker.isOptionalParameter(parameter)) continue;
    const type = checker.getTypeAtLocation(parameter).getNonNullableType();
    if (isOptionsRecord(type, checker)) continue;
    return ts.isIdentifier(parameter.name) ? parameter.name.text : "array binding";
  }
  return null;
}

/** Preserve the immediate caller and the actual imported constructor, including renamed imports. */
export function readSignature({
  node,
  checker,
  locate,
  request,
}: {
  readonly node: ts.SignatureDeclaration;
  readonly checker: Checker;
  readonly locate: (node: ts.Node) => Location;
  readonly request: SyntaxRequest;
}): Signature | undefined {
  const first = node.parameters[0]?.name;
  const count =
    node.parameters.length - (first && ts.isIdentifier(first) && first.text === "this" ? 1 : 0);
  const overLimit = request.maxParameters !== undefined && count > request.maxParameters;
  const optionalParameter =
    request.namedOptions && !overLimit ? optionalInput(node, checker) : null;
  if (!overLimit && optionalParameter === null) return;

  return {
    ...locate(node),
    count,
    optionalParameter,
    name: getName(node),
    interfaceName: getInterface(node),
    kind: ts.isFunctionTypeNode(node)
      ? "function-type"
      : ts.isCallSignatureDeclaration(node)
        ? "call"
        : ts.isConstructSignatureDeclaration(node) || ts.isConstructorTypeNode(node)
          ? "construct"
          : "method",
    context: getSignatureContext(node),
    options: getOptions(node, checker),
  };
}
