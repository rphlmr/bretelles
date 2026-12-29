import type { Signature } from "../engine/model/contract.public.ts";

const writableHooks = new Set(["construct", "write", "writev", "destroy", "final"]);
const transformHooks = new Set([...writableHooks, "read", "transform", "flush"]);

/**
 * Identify callbacks and type annotations that may follow a caller's contract.
 * These are syntactic hints. The project decides whether to report, review or accept them.
 * No arity limit, interface naming convention or severity is implied.
 */
export function mayHaveExternalSignature(signature: Signature): boolean {
  const { annotation, options, parameterTypes } = signature;

  if (signature.callback || signature.decorated) return true;

  if (
    signature.functionType &&
    parameterTypes.length === 3 &&
    parameterTypes[2] === "TypedPropertyDescriptor"
  )
    return true;

  if (annotation?.kind === "query" || annotation?.kind === "indexed") return true;

  if (annotation?.name === "NonNullable" && annotation.indexedArgument) return true;

  if (!options) return false;

  const { constructorName, property, module, argument } = options;

  // A Proxy's second argument contains traps named after the corresponding Reflect methods.
  if (constructorName === "Proxy")
    return module === null && argument === 1 && Object.hasOwn(Reflect, property);

  if (argument !== 0 || (module !== "node:stream" && module !== "stream")) return false;

  if (constructorName === "Writable") return writableHooks.has(property);

  return constructorName === "Transform" && transformHooks.has(property);
}
