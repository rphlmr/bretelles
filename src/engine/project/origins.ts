import type { Checker } from "typescript/sync";
import * as ts from "typescript/ast";

import type { Phase } from "../model/contract.ts";
import type { ExportsInput, Origin } from "./adapter.ts";

export function unwrap(expression: ts.Expression): ts.Expression {
  let node = expression;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertion(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

/** Static member names share one definition across global, import and export checks. */
export function accessKey(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const key = unwrap(node.argumentExpression);
  return ts.isStringLiteralLikeNode(key) ? key.text : null;
}

/** Resolve a direct named import, distinguishing global names from local lookalikes. */
export function getCalleeOrigin(callee: ts.Identifier, checker: Checker) {
  const symbol = checker.getSymbolAtLocation(callee);
  const local = symbol?.declarations.find((item) => !/\.d\.[cm]?ts$/.test(item.path));

  if (!local) {
    return { name: callee.text, module: null };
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
    name: (binding.propertyName ?? binding.name).text,
    module: statement.moduleSpecifier.text,
  };
}

/** Enumerate the identifiers introduced by a declaration, including nested destructuring. */
export function* getNames(binding: ts.BindingName): Generator<ts.Identifier> {
  if (ts.isIdentifier(binding)) {
    yield binding;
    return;
  }

  for (const element of binding.elements) {
    if (ts.isBindingElement(element) && element.name) {
      yield* getNames(element.name);
    }
  }
}

/** Resolve literal property names without evaluating computed expressions. */
export function getPropertyKey(key: ts.Node, constant = unwrap): string | null {
  if (ts.isComputedPropertyName(key)) {
    const value = constant(key.expression);
    return ts.isStringLiteralLikeNode(value) ? value.text : null;
  }

  return ts.isIdentifier(key) || ts.isStringLiteralLikeNode(key) ? key.text : null;
}

function getLocalBindings(source: ts.SourceFile) {
  const types = new Map<string, ts.TypeNode | null>();
  const values = new Map<string, ts.Expression | null>();
  const members = new Map<string, string>();
  const indirect = new Set<string>();

  /** Follow only whole const bindings. No property reads or calls. */
  function resolveConstant(expression: ts.Expression) {
    let node = unwrap(expression);
    const seen = new Set<string>();
    while (ts.isIdentifier(node) && !seen.has(node.text)) {
      const value = values.get(node.text);
      if (!value || indirect.has(node.text) || members.has(node.text)) break;
      seen.add(node.text);
      node = unwrap(value);
    }
    return node;
  }

  for (const statement of source.statements) {
    // A type import and a local function can legally share a name, as can a value and a local interface.
    if (ts.isTypeAliasDeclaration(statement)) {
      types.set(statement.name.text, statement.type);
    } else if (ts.isInterfaceDeclaration(statement)) {
      types.set(statement.name.text, null);
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      values.set(statement.name.text, null);
    }

    if (!ts.isVariableStatement(statement)) {
      continue;
    }

    for (const item of statement.declarationList.declarations) {
      for (const { text: name } of getNames(item.name)) {
        values.set(name, item.initializer ?? null);
        if (
          !(statement.declarationList.flags & ts.NodeFlags.Const) ||
          !ts.isIdentifier(item.name)
        ) {
          indirect.add(name);
        }
      }

      // Namespace, await import() and require() destructuring all select a member.
      if (!item.initializer || !ts.isObjectBindingPattern(item.name)) {
        continue;
      }

      for (const element of item.name.elements) {
        if (!element.name || !ts.isIdentifier(element.name) || element.dotDotDotToken) {
          continue;
        }

        const key = getPropertyKey(element.propertyName ?? element.name, resolveConstant);

        if (key !== null) {
          members.set(element.name.text, key);
          if (statement.declarationList.flags & ts.NodeFlags.Const && !element.initializer) {
            indirect.delete(element.name.text);
          }
        }
      }
    }
  }

  return { type: types, runtime: values, members, indirect, resolveConstant };
}

/** A changed type parameter still points to the same owner for cycle detection. */
function getTypeForward(node: ts.TypeReferenceNode | ts.ImportTypeNode) {
  const args = node.typeArguments ?? [];
  let parent = node.parent;

  while (ts.isParenthesizedTypeNode(parent)) {
    parent = parent.parent;
  }

  if (!ts.isTypeAliasDeclaration(parent)) {
    return null;
  }

  const parameters = parent.typeParameters ?? [];

  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const name = node.typeName.text;

    if (parameters.some((parameter) => parameter.name.text === name)) {
      return null;
    }
  }

  if (
    (ts.isImportTypeNode(node) && node.isTypeOf) ||
    args.length !== parameters.length ||
    parameters.some(
      (parameter) => parameter.constraint || parameter.defaultType || parameter.modifiers?.length,
    )
  ) {
    return "derived";
  }

  const unchanged = args.every(
    (arg, index) =>
      ts.isTypeReferenceNode(arg) &&
      ts.isIdentifier(arg.typeName) &&
      !arg.typeArguments?.length &&
      arg.typeName.text === parameters[index]?.name.text,
  );

  return unchanged ? "alias" : "derived";
}

type ResolvedOrigin = Origin & {
  readonly typeUsage?: NonNullable<ReturnType<typeof getTypeForward>>;
  readonly directImport?: true;
};

/** Calls and compound types construct APIs. Accesses and casts merely rename an existing value. */
export function createOriginResolver({ bindings, source, edges }: ExportsInput) {
  const locals = getLocalBindings(source);

  const { resolveConstant } = locals;

  function resolveOrigin(expression: ts.Node, space: Phase): ResolvedOrigin | null {
    const seen = new Set<ts.Node>();
    let cursor = expression;
    let member: string | null = null;
    let derived = false;
    let accesses = 0;
    let typeUsage: ResolvedOrigin["typeUsage"];

    while (!seen.has(cursor)) {
      seen.add(cursor);

      if (ts.isIdentifier(cursor)) {
        const local = locals[space].get(cursor.text);

        if (local === null) {
          return null;
        }

        if (local) {
          if (space === "runtime") {
            if (locals.indirect.has(cursor.text)) derived = true;
            if (locals.members.has(cursor.text)) accesses++;
            member = locals.members.get(cursor.text) ?? member;
          }

          cursor = local;
          continue;
        }

        const binding = bindings.get(cursor.text);

        if (!binding) {
          return null;
        }

        return {
          dependency: binding.dependency,
          member: { name: binding.member.name ?? member, phase: binding.member.phase },
          ...(derived || accesses > (binding.member.name === null ? 1 : 0)
            ? { derived: true }
            : {}),
          // A local value can share its name with a type import. Only the actual lookup path is reliable.
          ...(cursor === expression && { directImport: true }),
          ...(typeUsage && { typeUsage }),
        };
      } else if (ts.isPropertyAccessExpression(cursor)) {
        accesses++;
        member = cursor.name.text;
        cursor = cursor.expression;
      } else if (ts.isElementAccessExpression(cursor)) {
        accesses++;
        const key = resolveConstant(cursor.argumentExpression);
        if (!ts.isStringLiteralLikeNode(key)) derived = true;
        member = ts.isStringLiteralLikeNode(key) ? key.text : null;
        cursor = cursor.expression;
      } else if (ts.isTypeReferenceNode(cursor) || ts.isImportTypeNode(cursor)) {
        const kind = getTypeForward(cursor);

        if (!kind) {
          return null;
        }

        if (typeUsage !== "derived") {
          typeUsage = kind;
        }

        if (ts.isImportTypeNode(cursor)) {
          const dependency = edges.get(cursor);

          if (!dependency) {
            return null;
          }

          return {
            dependency,
            member: { name: dependency.selections[0]?.name ?? null, phase: "type" },
            typeUsage,
          };
        }

        cursor = cursor.typeName;
      } else if (ts.isParenthesizedTypeNode(cursor)) {
        cursor = cursor.type;
      } else if (ts.isQualifiedName(cursor)) {
        member = cursor.right.text;
        cursor = cursor.left;
      } else if (
        ts.isParenthesizedExpression(cursor) ||
        ts.isAsExpression(cursor) ||
        ts.isSatisfiesExpression(cursor) ||
        ts.isNonNullExpression(cursor) ||
        ts.isTypeAssertion(cursor) ||
        ts.isExpressionWithTypeArguments(cursor) ||
        ts.isAwaitExpression(cursor)
      ) {
        cursor = cursor.expression;
      } else {
        const dependency = edges.get(cursor);

        return dependency
          ? {
              dependency,
              member: { name: member, phase: dependency.phase },
              ...(derived || accesses > 1 ? { derived: true } : {}),
            }
          : null;
      }
    }

    return null;
  }

  return { resolveOrigin, resolveConstant };
}
