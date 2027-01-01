import * as ts from "typescript/ast";
import type { Checker } from "typescript/sync";

import type { Dependency, Location } from "../../model/contract.ts";
import { unwrap } from "../origins.ts";

type Imports = Map<ts.Identifier, { name: string; origin: Dependency }>;

/** Reuse the scanner's resolution. A paths mapping to local code can shadow even "react". */
export function reactImports(edges: ReadonlyMap<ts.Node, Dependency>) {
  const imports: Imports = new Map();
  for (const [node, origin] of edges) {
    if (
      !ts.isImportDeclaration(node) ||
      origin.phase !== "runtime" ||
      origin.resolution !== "external" ||
      origin.specifier !== "react" ||
      (origin.external?.package && origin.external.package !== "react")
    )
      continue;
    const clause = node.importClause;
    if (clause?.name) imports.set(clause.name, { name: "default", origin });
    const named = clause?.namedBindings;
    if (named && ts.isNamespaceImport(named)) imports.set(named.name, { name: "*", origin });
    else if (named) {
      for (const item of named.elements) {
        if (!item.isTypeOnly)
          imports.set(item.name, { name: (item.propertyName ?? item.name).text, origin });
      }
    }
  }
  return imports;
}

export type LocalFunction = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
export type Locate = (node: ts.Node) => Location;

export function isFunction(node: ts.Node): node is LocalFunction {
  return (
    ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
  );
}

function isDeclaration(node: ts.Identifier) {
  const { parent } = node;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isParameterDeclaration(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportClause(parent)) &&
    parent.name === node
  );
}

function initializer(name: ts.Identifier) {
  const { parent } = name;
  return ts.isVariableDeclaration(parent) &&
    parent.name === name &&
    parent.parent.flags & ts.NodeFlags.Const &&
    parent.initializer
    ? unwrap(parent.initializer)
    : undefined;
}

export type Bindings = ReturnType<typeof resolveBindings>;

/** Resolve declarations in one checker call per candidate file, including forward references. */
export function resolveBindings({
  identifiers,
  imports,
  checker,
}: {
  identifiers: readonly ts.Identifier[];
  imports: Imports;
  checker: Checker;
}) {
  const names = new Set(identifiers.filter(isDeclaration).map((id) => id.text));
  const candidates = identifiers.filter((node) => names.has(node.text));
  const symbols = checker.getSymbolAtLocation(candidates);
  const declarations = new Map<number, ts.Identifier>();
  const ids = new Map<ts.Identifier, number>();
  const reassigned = new Set<number>();
  for (const [i, node] of candidates.entries()) {
    const symbol = symbols[i];
    if (!symbol) continue;
    ids.set(node, symbol.id);
    if (isDeclaration(node)) declarations.set(symbol.id, node);
    const { parent } = node;
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      reassigned.add(symbol.id);
    }
  }

  function reference(expression: ts.Expression) {
    let node = unwrap(expression);
    const seen = new Set<ts.Identifier>();
    while (ts.isIdentifier(node) && !seen.has(node)) {
      seen.add(node);
      const id = ids.get(node);
      const name = id === undefined || reassigned.has(id) ? undefined : declarations.get(id);
      if (!name) return node;
      const alias = initializer(name);
      if (!alias || !ts.isIdentifier(alias)) return name;
      node = alias;
    }
    return node;
  }

  function hook(call: ts.CallExpression) {
    let callee = reference(call.expression);
    if (ts.isIdentifier(callee)) {
      const imported = imports.get(callee);
      if (imported) return { ...imported, member: imported.name };
      const alias = initializer(callee);
      if (!alias) return;
      callee = alias;
    }
    if (!ts.isPropertyAccessExpression(callee)) return;
    const base = reference(callee.expression);
    const binding = ts.isIdentifier(base) && imports.get(base);
    if (binding && (binding.name === "default" || binding.name === "*"))
      return {
        name: callee.name.text,
        origin: binding.origin,
        member: binding.name === "*" ? callee.name.text : "default",
      };
    return undefined;
  }

  function localFunction(expression: ts.Expression): LocalFunction | undefined {
    const node = reference(expression);
    if (isFunction(node)) return node;
    if (!ts.isIdentifier(node)) return;
    if (ts.isFunctionDeclaration(node.parent) && node.parent.name === node) return node.parent;
    const value = initializer(node);
    if (value && isFunction(value)) return value;
    return undefined;
  }

  /** Keep memoized closures separate. Captures can belong to an earlier render. */
  function memoizedCallback(expression: ts.Expression) {
    const node = reference(expression);
    if (!ts.isIdentifier(node)) return;
    const call = initializer(node);
    if (!call || !ts.isCallExpression(call) || hook(call)?.name !== "useCallback") return;
    const [callback, deps] = call.arguments;
    if (!callback || !deps || !ts.isArrayLiteralExpression(unwrap(deps))) return;
    const fn = unwrap(callback);
    return isFunction(fn) && !fn.parameters.length ? fn : undefined;
  }

  return { reference, hook, localFunction, memoizedCallback };
}
