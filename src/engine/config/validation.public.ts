import { handleInvalidPromise } from "./sync.public.ts";
import { types } from "node:util";
import * as z from "zod";

/** Only data objects can stand for a policy with optional fields. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || types.isProxy(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

export { isSynchronous, handleInvalidPromise } from "./sync.public.ts";

/** Reject non-boolean predicate results before they can silently whitelist a dependency. */
export function booleanResult(value: unknown, source: string): boolean {
  if (typeof value === "boolean") return value;

  handleInvalidPromise(value);
  throw new TypeError(`Return a boolean from ${source}.`);
}

/** Inspect invalid data without invoking application getters a second time. */
export function readField(input: unknown, path: readonly PropertyKey[]): unknown {
  let value = input;

  for (const key of path) {
    if (typeof value !== "object" || value === null || types.isProxy(value)) {
      return undefined;
    }

    value = Object.getOwnPropertyDescriptor(value, key)?.value;
  }

  return value;
}

/** Follow only invalid fields, including unexpected keys rejected by strict schemas. */
export function handleInvalidFields(input: unknown, error: z.ZodError) {
  function visit(issues: readonly z.core.$ZodIssue[], prefix: readonly PropertyKey[]) {
    for (const issue of issues) {
      const path = [...prefix, ...issue.path];
      handleInvalidPromise(readField(input, path));

      if (issue.code === "invalid_union") {
        for (const branch of issue.errors) {
          visit(branch, path);
        }
      }

      if (issue.code === "unrecognized_keys") {
        for (const key of issue.keys) {
          handleInvalidPromise(readField(input, [...path, key]));
        }
      }
    }
  }

  visit(error.issues, []);
}

/** Validate a definition at the point where it enters the checker. */
export function parseDefinition<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): z.output<Schema> {
  const result = schema.safeParse(input);

  if (!result.success) {
    handleInvalidFields(input, result.error);
    throw new Error(z.prettifyError(result.error), { cause: result.error });
  }

  return result.data;
}
