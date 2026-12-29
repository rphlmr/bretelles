import { types } from "node:util";

/** Do not run async functions, iterators or generators as synchronous policies. */
export function isSynchronous(value: unknown): value is (...args: unknown[]) => unknown {
  return (
    typeof value === "function" &&
    !types.isAsyncFunction(value) &&
    !types.isGeneratorFunction(value)
  );
}

/** A rejected configuration value must not overwrite the CLI's synchronous failure exit code. */
export function handleInvalidPromise(value: unknown) {
  if (types.isPromise(value)) {
    void value.catch(() => undefined);
  }
}

export function assertVisitor(value: unknown, { allowGenerator = false } = {}) {
  if (isSynchronous(value)) return;

  if (allowGenerator && types.isGeneratorFunction(value) && !types.isAsyncFunction(value)) return;

  handleInvalidPromise(value);
  throw new TypeError("Pass a synchronous visitor.");
}
