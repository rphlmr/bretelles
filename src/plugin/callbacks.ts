import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import type { RuleFactory, SyntaxNode } from "./contract.ts";
import {
  importedCall,
  isFunction,
  localFunction,
  outerExpression,
  scopeOf,
  staticName,
  unwrap,
  variable,
} from "./call-target.ts";
import { syntaxOnly } from "./scope.public.ts";

const text = z.string().trim().min(1);
const position = z.int().nonnegative().default(0);
const names = z.array(text).min(1);
const callback = z.strictObject({
  of: z.strictObject({ from: text, names }),
  methods: names,
  argumentIndex: position,
});

/** Methods that a callback passed to a particular import should avoid. */
export interface CallbackRestriction {
  /** Module specifier and original export names, before local aliases. */
  readonly of: { readonly from: string; readonly names: readonly string[] };
  /** Static method names on any receiver. */
  readonly methods: readonly string[];
  /** Zero-based callback position. Defaults to the first argument. */
  readonly argumentIndex?: number;
}

function enclosingFunction(node: SyntaxNode) {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent;

    if (isFunction(parent)) return parent;

    // Computed keys and static fields run at class definition. Instance fields wait for new.
    if (
      (parent.type === "PropertyDefinition" || parent.type === "AccessorProperty") &&
      !parent.static &&
      parent.value === child
    )
      return;
  }

  return undefined;
}

// Skip call collection when a JavaScript host exposes its imports up front.
function mayImport(sourceCode: object, from: string) {
  const ast = "ast" in sourceCode ? sourceCode.ast : undefined;

  if (!ast || typeof ast !== "object" || !("body" in ast) || !Array.isArray(ast.body)) return true;

  return ast.body.some(
    (node: SyntaxNode) =>
      node.type === "ImportDeclaration" &&
      node.source?.value === from &&
      node.importKind !== "type",
  );
}

/**
 * Check inline callbacks, named local functions and direct calls between them.
 * Passing a callback elsewhere does not imply it runs. Dynamic keys and other files are skipped.
 * @example noCallsInCallback({ of: { from: "react", names: ["useEffect"] }, methods: ["retry"] })
 */
export function noCallsInCallback(options: CallbackRestriction): RuleFactory {
  const { of, methods, argumentIndex } = parseDefinition(callback, options);
  const create: RuleFactory = (context) => {
    if (!mayImport(context.sourceCode, of.from)) return {};

    const calls = new Map<SyntaxNode, SyntaxNode[]>();
    const reachable = new Map<SyntaxNode, string>();

    function follow(target: SyntaxNode, root: string) {
      if (target.type === "MemberExpression") {
        const method = staticName(target.property, target.computed);

        if (method && methods.includes(method))
          context.report({
            node: target,
            message: `The callback passed to ${root}() can call .${method}().`,
          });

        return;
      }

      const fn = localFunction(context, target);

      if (fn && !fn.generator && !reachable.has(fn)) reachable.set(fn, root);
    }

    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);

        if (!callee) return;

        const owner = enclosingFunction(node);

        if (owner) {
          const targets = calls.get(owner) ?? [];
          targets.push(callee);
          calls.set(owner, targets);
        }

        const argument = unwrap(node.arguments?.[argumentIndex]);

        if (!argument) return;

        const source = importedCall(context, callee);

        if (source && source.from === of.from && of.names.includes(source.name))
          follow(argument, source.name);
      },
      "Program:exit"() {
        // Iterating the growing map also visits later declarations and stops at cycles.
        for (const [fn, root] of reachable)
          for (const target of calls.get(fn) ?? []) follow(target, root);
      },
    };
  };

  return syntaxOnly(create);
}

const receiver = z.strictObject({ method: text, argumentIndex: position });

/** An inline callback expected to work with its own handle. */
export interface ReceiverRestriction {
  /** Static method name on a bound identifier or a single property of an identifier or this. */
  readonly method: string;
  /** Zero-based callback position. Defaults to the first argument. */
  readonly argumentIndex?: number;
}

// A type query such as `typeof db.schema` can resolve to a value binding even when erased.
function inTypeQuery(identifier: SyntaxNode) {
  let node = identifier;

  while (node.parent?.type === "TSQualifiedName") node = node.parent;

  return node.parent?.type === "TSTypeQuery";
}

function readProperty(identifier: SyntaxNode, name: string) {
  const object = outerExpression(identifier);
  const member = object.parent;
  const pattern =
    member?.type === "VariableDeclarator" && member.init === object
      ? member.id
      : member?.type === "AssignmentExpression" && member.operator === "=" && member.left !== object
        ? member.left
        : undefined;

  if (pattern?.type === "ObjectPattern")
    return pattern.properties?.find(
      (item) => item.type === "Property" && staticName(item.key, item.computed) === name,
    )?.key;

  if (
    member?.type !== "MemberExpression" ||
    member.object !== object ||
    staticName(member.property, member.computed) !== name
  )
    return;

  const expression = outerExpression(member);
  const parent = expression.parent;

  if (
    parent?.type === "AssignmentExpression" &&
    parent.left === expression &&
    parent.operator === "="
  )
    return;

  return member;
}

/**
 * Report reads of a method's receiver inside its inline callback, respecting local shadowing.
 * Track db, ctx.db and this.db. Arrows inherit the surrounding this.
 * @example noReceiverInCallback({ method: "transaction" })
 */
export function noReceiverInCallback(options: ReceiverRestriction): RuleFactory {
  const { method, argumentIndex } = parseDefinition(receiver, options);
  const create: RuleFactory = (context) => {
    const thisProperties = new Map<SyntaxNode, string>();
    const reported = new Set<SyntaxNode>();

    function report(node: SyntaxNode, name: string) {
      if (reported.has(node)) return;

      reported.add(node);
      context.report({ node, message: `The ${method}() callback reuses its receiver ${name}.` });
    }

    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);

        if (
          callee?.type !== "MemberExpression" ||
          staticName(callee.property, callee.computed) !== method
        )
          return;

        const fn = unwrap(node.arguments?.[argumentIndex]);
        const target = unwrap(callee.object);

        if (!fn || !isFunction(fn) || !target) return;

        const member = target.type === "MemberExpression";
        const property = member ? staticName(target.property, target.computed) : undefined;
        const base = member ? unwrap(target.object) : target;

        if (!base || (member && !property)) return;

        if (base.type === "ThisExpression") {
          if (property && fn.type === "ArrowFunctionExpression") thisProperties.set(fn, property);

          return;
        }

        const binding = variable(context, base);

        if (!binding || typeof base.name !== "string") return;

        const { through } = scopeOf(context, fn);

        if (!through)
          throw new TypeError("Use a parser with scope references for noReceiverInCallback.");

        for (const ref of through) {
          if (
            ref.resolved !== binding ||
            !ref.isRead() ||
            ref.isTypeReference ||
            inTypeQuery(ref.identifier)
          )
            continue;

          const read = property ? readProperty(ref.identifier, property) : ref.identifier;

          if (read) report(read, property ? `${base.name}.${property}` : base.name);
        }
      },
      ThisExpression(node) {
        if (!thisProperties.size) return;

        for (let parent = node.parent; parent; parent = parent.parent) {
          if (
            parent.type === "ClassBody" ||
            (isFunction(parent) && parent.type !== "ArrowFunctionExpression")
          )
            return;

          const property = thisProperties.get(parent);
          const read = property && readProperty(node, property);

          if (read) {
            report(read, `this.${property}`);
            return;
          }
        }
      },
    };
  };

  return syntaxOnly(create);
}
