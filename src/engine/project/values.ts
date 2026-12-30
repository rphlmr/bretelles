import * as ts from "typescript/ast";
import {
  localTarget,
  type Binding,
  type Value,
  type ExportedValue,
  type MethodChain,
} from "../model/contract.public.ts";
import type { ExportsInput, ModuleInput } from "./adapter.ts";
import { getAccess, getPropertyKey, unwrapExpression } from "./origins.ts";

// Syntax facts only. Never invoke user code or assume the value of a spread.
export function readValues(
  input: Pick<ExportsInput, "source" | "locate" | "bindings"> &
    Pick<ModuleInput, "sources"> & {
      publicName: (local: string) => string | null;
    },
) {
  const { source, locate, bindings } = input;
  function resolve(expression: ts.Expression): Binding | null {
    const node = unwrapExpression(expression);

    if (ts.isIdentifier(node)) {
      const ref = bindings.get(node.text);

      if (!ref) {
        const name = input.publicName(node.text);
        return name === null ? null : { file: locate(node).file, name };
      }

      const { dependency, member } = ref;
      const target = localTarget(input, dependency);
      return target && member.phase === "runtime" && member.name !== null
        ? { file: target, name: member.name }
        : null;
    }

    const access = getAccess(node);

    if (access && ts.isIdentifier(access.base)) {
      const ref = bindings.get(access.base.text);

      if (ref?.member.name === null && ref.member.phase === "runtime") {
        const target = localTarget(input, ref.dependency);

        if (target) return { file: target, name: access.key };
      }
    }

    return null;
  }

  function read(expression: ts.Expression): Value {
    const node = unwrapExpression(expression);
    const at = locate(node);

    if (ts.isCallExpression(node)) return { ...at, kind: "call", callee: resolve(node.expression) };

    if (ts.isArrayLiteralExpression(node))
      return { ...at, kind: "array", items: node.elements.map(read) };

    if (ts.isObjectLiteralExpression(node)) {
      const properties = new Map<string, Value>();

      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop))
          return { ...locate(prop), kind: "unknown" };

        const value = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
        const key = getPropertyKey(prop.name);

        if (key === null || properties.has(key) || ts.isComputedPropertyName(value))
          return { ...locate(prop), kind: "unknown" };

        properties.set(key, read(value));
      }

      return { ...at, kind: "object", properties };
    }

    const binding = resolve(node);

    return binding ? { ...at, kind: "reference", binding } : { ...at, kind: "unknown" };
  }

  function chainFor(item: ts.VariableDeclaration, name: string) {
    const calls: Array<MethodChain["calls"][number]> = [];
    let node = item.initializer && unwrapExpression(item.initializer);

    while (node && ts.isCallExpression(node)) {
      const access = getAccess(node.expression);

      if (!access) break;

      const first = node.arguments[0];
      calls.push({
        ...locate(first ?? access.at),
        method: access.key,
        argument: first && node.arguments.length === 1 ? resolve(first) : null,
      });
      node = access.base;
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
