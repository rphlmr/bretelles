import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import type { RuleFactory, SyntaxNode } from "./contract.ts";
import { importedCall, outerExpression, localFunction, staticName, unwrap } from "./call-target.ts";
import { withRelatedFiles } from "./scope.public.ts";

const text = z.string().trim().min(1);
const target = z.strictObject({ name: text, from: text.exactOptional() });
const order = z
  .strictObject({ property: text, before: target, after: target })
  .refine(
    ({ before, after }) => before.from !== after.from || before.name !== after.name,
    "Choose two different calls.",
  );

interface CallTarget {
  /** Export name, or the name of a local function when from is omitted. */
  readonly name: string;
  /** Exact module specifier of the import. */
  readonly from?: string;
}

/** Relative order of two calls in a single array property. */
export interface CallOrder {
  readonly property: string;
  readonly before: CallTarget;
  readonly after: CallTarget;
}

function arrayProperty(array: SyntaxNode) {
  const node = outerExpression(array);
  const property = node.parent;

  if (property?.type !== "Property" || property.value !== node) return;

  return staticName(property.key, property.computed);
}

/**
 * When both calls appear directly in a literal array, require the first to precede the second.
 * Missing plugins, spreads and calls in other arrays are ignored.
 * @example requireCallOrder({ property: "plugins", before: { name: "assets" }, after: { from: "vite-plugin", name: "worker" } })
 */
export function requireCallOrder(options: CallOrder): RuleFactory {
  const { property, before, after } = parseDefinition(order, options);
  const create: RuleFactory = (context) => {
    function matches(callee: SyntaxNode, expected: CallTarget) {
      if (!expected.from) return callee.name === expected.name && !!localFunction(context, callee);

      const source = importedCall(context, callee);

      return source?.from === expected.from && source.name === expected.name;
    }

    return {
      ArrayExpression(node) {
        if (arrayProperty(node) !== property) return;

        let seenAfter = false;

        for (const element of node.elements ?? []) {
          const call = unwrap(element);
          const callee = unwrap(call?.callee);

          if (call?.type !== "CallExpression" || !callee) continue;

          if (!matches(callee, seenAfter ? before : after)) continue;

          if (seenAfter) {
            context.report({
              node: call,
              message: `${property} lists ${after.name}() before ${before.name}().`,
            });
            return;
          }

          seenAfter = true;
        }
      },
    };
  };

  return withRelatedFiles(create, []);
}
