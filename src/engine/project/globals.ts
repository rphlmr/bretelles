import type { Checker } from "typescript/sync";
import * as ts from "typescript/ast";

import type { GlobalAccess, Location } from "../model/contract.public.ts";
import { getPropertyKey } from "./origins.ts";

interface Access {
  readonly root: ts.Identifier;
  readonly parts: readonly string[];
  readonly site: ts.Node;
}

function readPath(expression: ts.Expression): { root: ts.Identifier; parts: string[] } | null {
  const parts: string[] = [];
  let node = expression;

  while (!ts.isIdentifier(node)) {
    if (ts.isPropertyAccessExpression(node)) {
      parts.push(node.name.text);
    } else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLikeNode(node.argumentExpression)
    ) {
      parts.push(node.argumentExpression.text);
    } else if (
      !ts.isAsExpression(node) &&
      !ts.isParenthesizedExpression(node) &&
      !ts.isNonNullExpression(node) &&
      !ts.isSatisfiesExpression(node) &&
      !ts.isTypeAssertion(node)
    ) {
      return null;
    }

    node = node.expression;
  }

  return { root: node, parts: parts.toReversed() };
}

function isValueUse(node: ts.Identifier) {
  const { parent } = node;

  if (ts.isShorthandPropertyAssignment(parent)) {
    return true;
  }

  if (
    ("name" in parent && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.initializer !== node) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isQualifiedName(parent) ||
    ts.isLabeledStatement(parent) ||
    ts.isBreakStatement(parent) ||
    ts.isContinueStatement(parent)
  ) {
    return false;
  }

  return true;
}

function isErased(node: ts.Node) {
  for (let cursor = node.parent; !ts.isSourceFile(cursor); cursor = cursor.parent) {
    if (ts.isTypeNode(cursor) && !ts.isExpressionWithTypeArguments(cursor)) {
      return true;
    }

    if (ts.isStatement(cursor)) {
      break;
    }
  }

  return false;
}

function getBindingKey(element: ts.BindingElement) {
  const key = element.propertyName ?? element.name;

  if (!key || element.dotDotDotToken) {
    return null;
  }

  return getPropertyKey(key);
}

function getBindingPath(element: ts.BindingElement) {
  const parts: string[] = [];
  let node: ts.Node = element;

  while (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const key = getBindingKey(node);

    if (!key) {
      return null;
    }

    parts.unshift(key);
    node = node.parent.parent;
  }

  const path =
    ts.isVariableDeclaration(node) && node.initializer ? readPath(node.initializer) : null;

  return path ? { root: path.root, parts: [...path.parts, ...parts] } : null;
}

function isAmbientGlobal(node: ts.VariableDeclaration) {
  if (!(node.flags & ts.NodeFlags.Ambient)) {
    return false;
  }

  const scope = node.parent.parent.parent;

  if (ts.isSourceFile(scope)) {
    return true;
  }

  return (
    ts.isModuleBlock(scope) &&
    ts.isModuleDeclaration(scope.parent) &&
    scope.parent.keyword === ts.SyntaxKind.ModuleKeyword &&
    ts.isIdentifier(scope.parent.name) &&
    scope.parent.name.text === "global"
  );
}

// Resolve only candidate roots and their initializers. A local binding, even a hoisted one, hides a global.
function resolveRoots(accesses: readonly Access[], checker: Checker) {
  const aliases = new Map<ts.Identifier, ReturnType<typeof readPath>>();
  let pending = new Set(accesses.map((access) => access.root));

  while (pending.size) {
    const identifiers = [...pending];
    const symbols = checker.getSymbolAtLocation(identifiers);
    pending = new Set();

    for (const [index, root] of identifiers.entries()) {
      const symbol = ts.isShorthandPropertyAssignment(root.parent)
        ? checker.getShorthandAssignmentValueSymbol(root.parent)
        : symbols[index];
      const declaration = symbol?.declarations.find((item) => !/\.d\.[cm]?ts$/.test(item.path));

      if (!declaration) {
        continue;
      }

      // Never follow a call, a parameter, an imported object or a fabricated dynamic key.
      const binding = declaration.resolve();

      if (binding && ts.isTypeOnlyImportDeclaration(binding)) {
        continue;
      }

      const path =
        binding && ts.isBindingElement(binding)
          ? getBindingPath(binding)
          : binding && ts.isVariableDeclaration(binding) && binding.initializer
            ? readPath(binding.initializer)
            : null;
      aliases.set(root, path);

      if (path && !aliases.has(path.root)) {
        pending.add(path.root);
      }
    }
  }

  return aliases;
}

function getGlobalName(access: Access, aliases: ReturnType<typeof resolveRoots>) {
  let { root } = access;
  const parts = [...access.parts];
  const seen = new Set<ts.Identifier>();

  // Reading an alias of a value is already reported at its initializer.
  if (!parts.length && aliases.has(root)) {
    return null;
  }

  while (aliases.has(root)) {
    const path = aliases.get(root);

    if (!path || seen.has(root)) {
      return null;
    }

    seen.add(root);
    parts.unshift(...path.parts);
    root = path.root;
  }

  parts.unshift(root.text);

  return parts;
}

/** Collect statically named accesses using the same program and checker as the import graph. */
export function createGlobalReader({
  checker,
  locate,
}: {
  readonly checker: Checker;
  readonly locate: (node: ts.Node) => Location;
}) {
  const accesses: Access[] = [];
  const globals: GlobalAccess[] = [];

  function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) {
      if (isValueUse(node) && !isErased(node)) {
        accesses.push({ root: node, parts: [], site: node });
      }

      return;
    }

    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name) && isAmbientGlobal(node)) {
        globals.push({ ...locate(node), path: [node.name.text], kind: "declaration" });
      }

      return;
    }

    if (ts.isBindingElement(node)) {
      const key = getBindingKey(node);
      const path = key ? getBindingPath(node) : null;

      if (path) {
        accesses.push({ ...path, site: node });
      }

      return;
    }

    if (
      ts.isPropertyAccessExpression(node) ||
      (ts.isElementAccessExpression(node) && ts.isStringLiteralLikeNode(node.argumentExpression))
    ) {
      const path = readPath(node);

      if (path && !isErased(node)) {
        accesses.push({ ...path, site: node });
      }
    }
  }

  function finish() {
    const aliases = resolveRoots(accesses, checker);

    for (const access of accesses) {
      const name = getGlobalName(access, aliases);

      if (name) {
        globals.push({
          ...locate(access.site),
          path: name,
          ...((aliases.has(access.root) || ts.isBindingElement(access.site)) && { indirect: true }),
          kind: ts.isBindingElement(access.site) ? "binding" : "read",
        });
      }
    }

    return globals.toSorted((a, b) => a.line - b.line || a.column - b.column);
  }

  return { visit, finish };
}
