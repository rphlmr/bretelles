import * as ts from "typescript/ast";
import type { Binding, Value, ExportedValue, MethodChain } from "../model/contract.public.ts";
import type { ExportsInput } from "./adapter.ts";
import { getPropertyKey } from "./origins.ts";

// Syntax facts only. Never invoke user code or assume the value of a spread.
export function readValues({ source, locate, bindings }: ExportsInput) {
  function resolve(node: ts.Node): Binding | null {
    if (ts.isIdentifier(node)) {
      const ref = bindings.get(node.text);

      if (!ref) return { file: locate(node).file, name: node.text };

      const { dependency, member } = ref;
      return dependency.resolution !== "undeclared" &&
        dependency.target &&
        member.phase === "runtime" &&
        member.name !== null
        ? { file: dependency.target, name: member.name }
        : null;
    }

    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const ref = bindings.get(node.expression.text);

      if (
        ref?.member.name === null &&
        ref.dependency.resolution !== "undeclared" &&
        ref.member.phase === "runtime" &&
        ref.dependency.target
      )
        return { file: ref.dependency.target, name: node.name.text };
    }

    return null;
  }

  function read(node: ts.Node): Value {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isTypeAssertion(node) ||
      ts.isNonNullExpression(node)
    )
      return read(node.expression);

    const at = locate(node);

    if (ts.isCallExpression(node)) return { ...at, kind: "call", callee: resolve(node.expression) };

    if (ts.isArrayLiteralExpression(node))
      return { ...at, kind: "array", items: node.elements.map(read) };

    if (ts.isObjectLiteralExpression(node)) {
      const properties = new Map<string, Value>();

      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop))
          return { ...locate(prop), kind: "unknown" };

        const key = getPropertyKey(prop.name);

        if (key === null || properties.has(key)) return { ...locate(prop), kind: "unknown" };

        properties.set(key, read(ts.isPropertyAssignment(prop) ? prop.initializer : prop.name));
      }

      return { ...at, kind: "object", properties };
    }

    const binding = resolve(node);

    return binding ? { ...at, kind: "reference", binding } : { ...at, kind: "unknown" };
  }

  function chainFor(item: ts.VariableDeclaration, name: string) {
    const calls: Array<MethodChain["calls"][number]> = [];
    let node = item.initializer;

    while (node && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const first = node.arguments[0];
      calls.push({
        ...locate(first ?? node.expression.name),
        method: node.expression.name.text,
        argument: first && node.arguments.length === 1 ? resolve(first) : null,
      });
      node = node.expression.expression;
    }

    if (calls.length) chains.push({ ...locate(item.name), name, calls: calls.toReversed() });
  }

  const chains: MethodChain[] = [];
  const values: ExportedValue[] = [];

  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;

    const exported = statement
      .getModifiers()
      ?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword);

    for (const item of statement.declarationList.declarations) {
      if (!ts.isIdentifier(item.name) || !item.initializer) continue;

      chainFor(item, item.name.text);

      if (exported)
        values.push({ ...locate(item.name), name: item.name.text, value: read(item.initializer) });
    }
  }

  return { values, chains };
}
