import { handleInvalidPromise } from "../engine/config/sync.public.ts";

// A for-of loop would silently drop a generator's return value.
export function* yielded<T>(items: Iterable<T, void>, helper: "relatedFiles" | "onProject") {
  if (!items || typeof items !== "object" || typeof items[Symbol.iterator] !== "function") {
    handleInvalidPromise(items);
    throw new TypeError(`Return an iterable from ${helper}, or [] for no results.`);
  }

  const returned: unknown = yield* items;

  if (returned !== undefined) {
    handleInvalidPromise(returned);
    throw new TypeError(`Use yield or yield* to emit results from the ${helper} generator.`);
  }
}
