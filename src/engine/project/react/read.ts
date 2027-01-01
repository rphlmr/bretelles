import * as ts from "typescript/ast";
import type { Checker } from "typescript/sync";

import type { Dependency } from "../../model/contract.ts";
import { unwrap } from "../origins.ts";
import {
  isFunction,
  reactImports,
  resolveBindings,
  type Bindings,
  type Locate,
} from "./bindings.ts";
import type { Effect, EffectGraph } from "../../rules/contract.ts";
import {
  effectFunction,
  isFresh,
  previousChange,
  readUpdates,
  type StateBindings,
} from "./updates.ts";

function componentName(body: ts.Block) {
  const fn = body.parent;
  if ((ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)) && fn.name) return fn.name.text;
  const { parent } = fn;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return "anonymous component";
}

function tupleName(element: ts.ArrayBindingElement | undefined) {
  if (
    element &&
    ts.isBindingElement(element) &&
    !element.dotDotDotToken &&
    !element.initializer &&
    element.name &&
    ts.isIdentifier(element.name)
  )
    return element.name;
  return undefined;
}

/** Cheap negative filter before requesting symbols. Only local variables can be state,
 * aliases or freshly allocated dependencies. Names alone never establish an edge. */
function candidates(body: ts.Block) {
  const tuples: {
    call: ts.CallExpression;
    value: ts.Identifier | undefined;
    setter: ts.Identifier;
  }[] = [];
  const locals = new Set<string>();
  const allocations = new Set<ts.Expression>();
  const calls: ts.CallExpression[] = [];
  for (const statement of body.statements) {
    if (ts.isExpressionStatement(statement)) {
      const call = unwrap(statement.expression);
      if (ts.isCallExpression(call) && !ts.isOptionalChain(call)) calls.push(call);
    }
    if (
      !ts.isVariableStatement(statement) ||
      !(statement.declarationList.flags & ts.NodeFlags.Const)
    )
      continue;
    for (const item of statement.declarationList.declarations) {
      if (!item.initializer) continue;
      const call = unwrap(item.initializer);
      if (ts.isIdentifier(item.name) && (ts.isIdentifier(call) || isFresh(call))) {
        locals.add(item.name.text);
        if (isFresh(call)) allocations.add(item.name);
      }
      if (!ts.isArrayBindingPattern(item.name) || !ts.isCallExpression(call)) continue;
      const first = item.name.elements[0];
      const value = tupleName(first);
      const setter = tupleName(item.name.elements[1]);
      // The native TypeScript parser represents an elision as an unnamed binding.
      if (setter && first && (value || ts.isOmittedExpression(first) || !first.name)) {
        tuples.push({ call, value, setter });
        if (value) locals.add(value.text);
      }
    }
  }
  if (!tuples.length) return;
  const effects = calls.filter((call) => {
    const array = call.arguments[1];
    if (!array) return true;
    const deps = unwrap(array);
    return (
      ts.isArrayLiteralExpression(deps) &&
      deps.elements.some((item) => {
        const value = unwrap(item);
        return isFresh(value) || (ts.isIdentifier(value) && locals.has(value.text));
      })
    );
  });
  return effects.length ? { tuples, effects, allocations } : undefined;
}
type Candidate = NonNullable<ReturnType<typeof candidates>>;

function dependencies({
  bindings,
  states,
  array,
}: {
  bindings: Bindings;
  states: StateBindings;
  array: ts.Expression | undefined;
}) {
  const inputs = new Set<string>();
  const deps = array && unwrap(array);
  let fresh: string | undefined;
  if (deps && ts.isArrayLiteralExpression(deps)) {
    for (const item of deps.elements) {
      const node = bindings.reference(item);
      const input = states.values.get(node);
      if (input) inputs.add(input);
      else if (isFresh(node)) fresh ??= ts.isArrayLiteralExpression(node) ? "array" : "object";
      else if (ts.isIdentifier(node) && states.allocations.has(node)) fresh ??= node.text;
    }
  }
  return { inputs, fresh, everyRender: !array };
}

function readComponent({
  candidate,
  bindings,
  locate,
}: {
  candidate: Candidate;
  bindings: Bindings;
  locate: Locate;
}) {
  const { tuples, effects, allocations } = candidate;
  const states: StateBindings = { values: new Map(), setters: new Map(), allocations };
  for (const { call, value, setter } of tuples) {
    const hook = bindings.hook(call)?.name;
    const state = value?.text ?? `state set by ${setter.text}`;
    if (hook === "useReducer") {
      const [reducer] = call.arguments;
      if (!reducer || call.arguments.length !== 2) continue;
      const change = previousChange(reducer, bindings);
      if (!change) continue;
      states.setters.set(setter, { state, reducer: { change, site: locate(reducer) } });
    } else if (hook === "useState") {
      states.setters.set(setter, { state });
    } else continue;
    if (value) states.values.set(value, value.text);
  }
  const reactions: Effect[] = [];
  if (!states.setters.size) return reactions;
  for (const call of effects) {
    const hook = bindings.hook(call);
    if (!hook || (hook.name !== "useEffect" && hook.name !== "useLayoutEffect")) continue;
    const [callback, array] = call.arguments;
    const setup = callback && effectFunction(callback, { bindings, states });
    if (!setup) continue;
    const triggers = dependencies({ bindings, states, array });
    if (!triggers.everyRender && !triggers.inputs.size && !triggers.fresh) continue;
    const { writes, written } = readUpdates({ setup, bindings, states, locate });
    if (writes.length || written.size)
      reactions.push({
        origin: hook.origin,
        member: hook.member,
        site: { ...locate(call), hook: hook.name },
        ...triggers,
        writes,
        written,
      });
  }
  return reactions;
}

/** Participate in the existing syntax walk. No compiler handles escape the scan. */
export function createEffectReader({ checker, locate }: { checker: Checker; locate: Locate }) {
  const bodies: ts.Block[] = [];
  const identifiers: ts.Identifier[] = [];
  function visit(node: ts.Node) {
    if (ts.isBlock(node) && isFunction(node.parent)) bodies.push(node);
    if (
      ts.isIdentifier(node) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    )
      identifiers.push(node);
  }
  function finish(edges: ReadonlyMap<ts.Node, Dependency>) {
    const graphs: EffectGraph[] = [];
    if (!bodies.length) return graphs;
    const imports = reactImports(edges);
    const names = new Set(Array.from(imports.values(), ({ name }) => name));
    if (
      !names.has("default") &&
      !names.has("*") &&
      !(
        (names.has("useState") || names.has("useReducer")) &&
        (names.has("useEffect") || names.has("useLayoutEffect"))
      )
    )
      return graphs;
    let bindings: Bindings | undefined;
    for (const body of bodies) {
      const candidate = candidates(body);
      if (!candidate) continue;
      bindings ??= resolveBindings({ identifiers, imports, checker });
      const effects = readComponent({ candidate, bindings, locate });
      if (effects.length) graphs.push({ component: componentName(body), effects });
    }
    return graphs;
  }
  return { visit, finish };
}
