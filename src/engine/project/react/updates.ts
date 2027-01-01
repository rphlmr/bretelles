import * as ts from "typescript/ast";

import type { EffectStep, Location } from "../../model/contract.ts";
import { unwrap } from "../origins.ts";
import { isFunction, type Bindings, type LocalFunction, type Locate } from "./bindings.ts";
import type { StateWrite } from "../../rules/contract.ts";
import { isDeferred } from "../../rules/contract.ts";

interface Writer {
  readonly state: string;
  readonly reducer?: { change: NonNullable<ReturnType<typeof previousChange>>; site: Location };
}

export interface StateBindings {
  readonly values: Map<ts.Expression, string>;
  readonly setters: Map<ts.Expression, Writer>;
  /** Literal allocations made during this render or a call from setup. */
  readonly allocations: Set<ts.Expression>;
}

type Call = EffectStep["via"][number];
type Via = { previous: Via; call: Call; deferred: boolean } | undefined;
type Change = EffectStep["update"]["change"];

// Share the prefix of local call paths. Only a recognized setter needs a full trace.
function follow(previous: Via, call: Call): Via {
  return { previous, call, deferred: previous?.deferred || isDeferred(call) };
}

function trace(via: Via) {
  const calls: Call[] = [];
  for (let step = via; step; step = step.previous) calls.push(step.call);
  return calls.toReversed();
}

export function isFresh(node: ts.Expression) {
  return ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node);
}

function singleExpression(fn: LocalFunction, mode: "return" | "call") {
  if (!fn.body || !ts.isBlock(fn.body)) return fn.body;
  const [first] = fn.body.statements;
  if (!first || fn.body.statements.length !== 1) return;
  if (ts.isReturnStatement(first) || (mode === "call" && ts.isExpressionStatement(first)))
    return first.expression;
  return undefined;
}

function transformation(node: ts.Expression, bindings: Bindings) {
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    return { operand: bindings.reference(node.operand), change: "toggle" } as const;
  }
  if (!ts.isBinaryExpression(node)) return;
  const operator = node.operatorToken.kind;
  if (operator !== ts.SyntaxKind.PlusToken && operator !== ts.SyntaxKind.MinusToken) return;
  const amount = unwrap(node.right);
  if (!ts.isNumericLiteral(amount) || !(Number(amount.text) > 0)) return;
  return {
    operand: bindings.reference(node.left),
    change: operator === ts.SyntaxKind.PlusToken ? "increment" : "decrement",
  } as const;
}

/** Both an actionless reducer and a memoized updater must change their own parameter. */
export function previousChange(value: ts.Expression, bindings: Bindings) {
  const fn = unwrap(value);
  if (
    !isFunction(fn) ||
    fn.parameters.length !== 1 ||
    ("asteriskToken" in fn && fn.asteriskToken) ||
    fn.modifiers?.some((item) => item.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return;
  const [param] = fn.parameters;
  if (!param || !ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer) return;
  const result = singleExpression(fn, "return");
  const step = result && transformation(unwrap(result), bindings);
  return step?.operand === param.name ? step.change : undefined;
}

/** Follow a memoized call only when the setter uses the current value supplied by React. */
export function effectFunction(
  expression: ts.Expression,
  { bindings, states }: { bindings: Bindings; states: StateBindings },
) {
  const direct = bindings.localFunction(expression);
  if (direct) return direct;
  const callback = bindings.memoizedCallback(expression);
  if (!callback) return;
  const body = singleExpression(callback, "call");
  const call = body && unwrap(body);
  if (!call || !ts.isCallExpression(call) || call.arguments.length !== 1) return;
  const writer = states.setters.get(bindings.reference(call.expression));
  const [value] = call.arguments;
  if (writer && !writer.reducer && value && previousChange(value, bindings)) return callback;
  return undefined;
}

/** Match only writes whose input we can explain. A setter can bail out even on a closed path. */
function classify({
  value,
  nextState,
  bindings,
  states,
  asynchronous,
}: {
  value: ts.Expression;
  nextState: string;
  bindings: Bindings;
  states: StateBindings;
  asynchronous: boolean;
}): { change: Change; input?: string } | undefined {
  const updater = bindings.localFunction(value);
  const result = updater ? singleExpression(updater, "return") : value;
  if (!result) return;
  const node = bindings.reference(result);
  const previous = updater?.parameters[0]?.name;
  if (isFresh(node) || states.allocations.has(node)) return { change: "fresh" };
  if (node === previous || states.values.get(node) === nextState) return;
  const copy = states.values.get(node);
  if (copy) return { change: "copy", input: copy };

  const step = transformation(node, bindings);
  if (step) {
    const { operand, change } = step;
    if (operand === previous) return { change };
    const input = states.values.get(operand);
    return input ? { change, input } : undefined;
  }
  if (
    asynchronous &&
    (ts.isIdentifier(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node) ||
      ts.isCallExpression(node) ||
      ts.isAwaitExpression(node))
  ) {
    return { change: "async-result" };
  }
  return undefined;
}

function callName(call: ts.CallExpression) {
  const callee = unwrap(call.expression);
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return "promise";
}

function awaitedValue(expression: ts.Expression) {
  let node = unwrap(expression);
  while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    node = unwrap(node.expression);
  return ts.isAwaitExpression(node) ? node : undefined;
}

function continuation(call: ts.CallExpression) {
  const access = unwrap(call.expression);
  if (!ts.isPropertyAccessExpression(access)) return;
  const kind = access.name.text;
  if (kind !== "then" && kind !== "catch" && kind !== "finally") return;
  return { kind, call, receiver: unwrap(access.expression) } as const;
}

/** A branch after a write can replace it before React commits the batch. */
function straightLine(body: ts.Block) {
  const [first] = body.statements;
  const statements =
    first && body.statements.length === 1 && ts.isTryStatement(first) && !first.finallyBlock
      ? first.tryBlock.statements
      : body.statements;
  return statements.every(
    (item) =>
      ts.isExpressionStatement(item) ||
      ts.isVariableStatement(item) ||
      ts.isReturnStatement(item) ||
      ts.isFunctionDeclaration(item) ||
      ts.isEmptyStatement(item),
  )
    ? statements
    : [];
}

/** Follow straight-line setup and known continuations only. Never descend into a registered
 * listener, returned cleanup, arbitrary argument, guarded branch or uncalled local function. */
export function readUpdates({
  setup,
  bindings,
  states,
  locate,
}: {
  setup: LocalFunction;
  bindings: Bindings;
  states: StateBindings;
  locate: Locate;
}) {
  const writes: StateWrite[] = [];
  const pending: { fn: LocalFunction; via: Via }[] = [{ fn: setup, via: undefined }];
  const synchronous = new Set<LocalFunction>();
  const deferred = new Set<LocalFunction>();
  const requests = new Map<ts.Expression, ts.CallExpression>();
  const written = new Set<string>();
  const batched = new Set<string>();
  let repeated = false;

  function update({
    call,
    args,
    via,
  }: {
    call: ts.Identifier;
    args?: readonly ts.Expression[];
    via: Via;
  }) {
    const writer = states.setters.get(bindings.reference(call));
    if (!writer) return;
    const { state: nextState, reducer } = writer;
    const asynchronous = via?.deferred ?? false;
    // Count even unsupported writes before classifying. A second dispatch can undo a toggle.
    if (!asynchronous) {
      if (written.has(nextState)) batched.add(nextState);
      written.add(nextState);
    }
    // Omitted args here mean a promise passes its result straight to a setter.
    // Only an explicit dispatch() is known to have no action.
    if (reducer ? args?.length !== 0 : args?.length === 0) return;
    const value = args?.[0];
    const result = reducer
      ? { change: reducer.change }
      : value
        ? classify({
            value,
            nextState,
            states,
            bindings,
            asynchronous,
          })
        : { change: "async-result" as const };
    if (!result) return;
    const { change, ...input } = result;
    writes.push({
      nextState,
      ...input,
      via: trace(via),
      update: {
        ...locate(call),
        setter: call.text,
        change,
        ...(reducer && { reducer: reducer.site }),
      },
    });
  }

  function followChain(last: NonNullable<ReturnType<typeof continuation>>, via: Via) {
    const chain = [last];
    let { receiver } = last;
    while (ts.isCallExpression(receiver)) {
      const previous = continuation(receiver);
      if (!previous) break;
      chain.push(previous);
      receiver = previous.receiver;
    }
    // A pre-existing thenable can represent a subscription. Require a call started by setup.
    const root = ts.isCallExpression(receiver)
      ? receiver
      : requests.get(bindings.reference(receiver));
    if (!root || ts.isOptionalChain(root)) return;
    if (root === receiver) execute(root, via);
    let name = `${callName(root)}(…)`;
    for (const { call, kind } of chain.toReversed()) {
      name += `.${kind}(…)`;
      const path = follow(via, { ...locate(call), kind, name });
      for (const arg of call.arguments.slice(0, kind === "then" ? 2 : 1)) {
        const fn = effectFunction(arg, { bindings, states });
        if (fn) pending.push({ fn, via: path });
        else if (ts.isIdentifier(arg) && kind !== "finally") update({ call: arg, via: path });
      }
    }
  }

  function execute(expression: ts.Expression, via: Via): Via {
    let node = unwrap(expression);
    while (ts.isVoidExpression(node)) node = unwrap(node.expression);
    const boundary = awaitedValue(node);
    if (boundary) {
      const awaited = unwrap(boundary.expression);
      execute(awaited, via);
      const name = ts.isCallExpression(awaited) ? `await ${callName(awaited)}(…)` : "await";
      return follow(via, { ...locate(boundary), kind: "await", name });
    }
    if (!ts.isCallExpression(node) || ts.isOptionalChain(node)) return via;
    const callee = unwrap(node.expression);
    const continuationCall = continuation(node);
    if (continuationCall) {
      followChain(continuationCall, via);
    } else if (ts.isIdentifier(callee) && states.setters.has(bindings.reference(callee))) {
      const [value] = node.arguments;
      const path = value && awaitedValue(value) ? execute(value, via) : via;
      update({ call: callee, args: node.arguments, via: path });
      return path;
    } else {
      const fn = effectFunction(callee, { bindings, states });
      if (fn) {
        const name = ts.isIdentifier(callee) ? callee.text : "IIFE";
        pending.push({ fn, via: follow(via, { ...locate(callee), kind: "call", name }) });
      }
    }
    return via;
  }

  // A helper may be called both directly and by a promise. Visit each execution context once.
  for (const task of pending) {
    const { fn } = task;
    let { via } = task;
    const seen = via?.deferred ? deferred : synchronous;
    if (seen.has(fn)) {
      // Repeated synchronous calls can cancel a toggle or recurse before a commit.
      if (!via?.deferred) repeated = true;
      continue;
    }
    if (!fn.body || ("asteriskToken" in fn && fn.asteriskToken)) continue;
    seen.add(fn);
    if (!ts.isBlock(fn.body)) {
      execute(fn.body, via);
      continue;
    }
    for (const statement of straightLine(fn.body)) {
      if (ts.isExpressionStatement(statement)) via = execute(statement.expression, via);
      else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!declaration.initializer) continue;
          const value = unwrap(declaration.initializer);
          via = execute(value, via);
          if (
            ts.isIdentifier(declaration.name) &&
            statement.declarationList.flags & ts.NodeFlags.Const
          ) {
            if (ts.isCallExpression(value)) requests.set(declaration.name, value);
            if (isFresh(value)) states.allocations.add(declaration.name);
          }
        }
      } else if (ts.isReturnStatement(statement)) {
        if (statement.expression) execute(statement.expression, via);
        break;
      }
    }
  }
  // React batches writes. A later replacement or updater can undo an earlier change.
  return {
    written,
    writes:
      repeated || batched.size
        ? writes.filter(
            ({ nextState, via }) => (!repeated && !batched.has(nextState)) || via.some(isDeferred),
          )
        : writes,
  };
}
