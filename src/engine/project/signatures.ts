import type { Checker } from "typescript/sync";
import * as ts from "typescript/ast";

import type { Location, Signature } from "../model/contract.public.ts";
import { outerExpression, unwrapExpression } from "./origins.ts";

function getName(node: ts.SignatureDeclaration, parent: ts.Node) {
  if ("name" in node && node.name && ts.isIdentifier(node.name)) {
    return node.name.text;
  }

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
  if (ts.isFunctionTypeNode(node)) {
    for (let cursor = node.parent; !ts.isSourceFile(cursor); cursor = cursor.parent) {
      if (ts.isInterfaceDeclaration(cursor)) {
        return cursor.name.text;
      }
    }
  }

  return null;
}

function typeName(type: ts.TypeNode | undefined) {
  return type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)
    ? type.typeName.text
    : null;
}

function readAnnotation(node: ts.Node): Signature["annotation"] {
  const parent = node.parent;

  if (!ts.isVariableDeclaration(parent) || parent.initializer !== node || !parent.type) return null;

  const type = parent.type;
  const argument = ts.isTypeReferenceNode(type) && type.typeArguments?.[0];

  return {
    kind: ts.isTypeQueryNode(type)
      ? "query"
      : ts.isIndexedAccessTypeNode(type)
        ? "indexed"
        : ts.isTypeReferenceNode(type)
          ? "reference"
          : "other",
    name: typeName(type),
    indexedArgument: !!argument && ts.isIndexedAccessTypeNode(argument),
  };
}

function getOptions(
  field: ts.SignatureDeclaration | ts.PropertyAssignment,
  checker: Checker,
): Signature["options"] {
  const object = field.parent;

  if (
    !ts.isObjectLiteralExpression(object) ||
    !("name" in field) ||
    !field.name ||
    !(ts.isIdentifier(field.name) || ts.isStringLiteralLikeNode(field.name))
  ) {
    return null;
  }

  const outer = outerExpression(object);

  if (!ts.isNewExpression(outer.parent)) return null;

  const argument = outer.parent.arguments?.findIndex((item) => item === outer) ?? -1;
  const callee = unwrapExpression(outer.parent.expression);

  if (argument < 0 || !ts.isIdentifier(callee)) {
    return null;
  }

  const symbol = checker.getSymbolAtLocation(callee);
  const local = symbol?.declarations.find((item) => !/\.d\.[cm]?ts$/.test(item.path));

  if (!local) {
    return { constructorName: callee.text, module: null, argument, property: field.name.text };
  }

  const binding = ts.isImportSpecifier.Handle(local) ? local.resolve() : undefined;

  if (!binding || binding.isTypeOnly) {
    return null;
  }

  const clause = binding.parent.parent;
  const statement = clause.parent;

  if (
    !ts.isImportClause(clause) ||
    clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
    !ts.isImportDeclaration(statement) ||
    !ts.isStringLiteralLikeNode(statement.moduleSpecifier)
  ) {
    return null;
  }

  return {
    constructorName: (binding.propertyName ?? binding.name).text,
    module: statement.moduleSpecifier.text,
    argument,
    property: field.name.text,
  };
}

/** Preserve the immediate caller and the actual imported constructor, including renamed imports. */
export function readSignature({
  node,
  checker,
  locate,
}: {
  readonly node: ts.SignatureDeclaration;
  readonly checker: Checker;
  readonly locate: (node: ts.Node) => Location;
}): Signature {
  const parameters = node.parameters.filter(
    (parameter) => !ts.isIdentifier(parameter.name) || parameter.name.text !== "this",
  );
  const outer = outerExpression(node);
  const { parent } = outer;

  return {
    ...locate(node),
    count: parameters.length,
    name: getName(node, parent),
    interfaceName: getInterface(node),
    functionType: ts.isFunctionTypeNode(node),
    parameterTypes: parameters.map((p) => typeName(p.type)),
    annotation: readAnnotation(outer),
    decorated: node.parameters.some((p) => p.modifiers?.some(ts.isDecorator)),
    callback:
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      !!parent.arguments?.some((item) => item === outer),
    options: getOptions(ts.isPropertyAssignment(parent) ? parent : node, checker),
  };
}
