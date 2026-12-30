import assert from "node:assert/strict";

interface Diagnostic {
  file: string;
  code: string;
  help?: string | null | undefined;
}

function identity({ file, code }: Diagnostic) {
  return JSON.stringify([file, code]);
}

// Each expectation consumes one diagnostic. Two requested substrings can
// overlap, so a first match may have to move to a different occurrence.
function missingHelp(expected: readonly string[], received: readonly Diagnostic[]) {
  const first = expected[0];

  if (!first) return;

  if (expected.every((text) => text === first)) {
    const count = received.filter((item) => item.help?.includes(first)).length;
    return count < expected.length ? first : undefined;
  }

  const assigned = new Map<number, string>();

  function match(request: string) {
    const queue = new Set([request]);
    const previous = new Map<string, { index: number; text: string }>();

    for (const text of queue)
      for (const [index, item] of received.entries()) {
        if (!item.help?.includes(text)) continue;

        const owner = assigned.get(index);

        if (owner === undefined) {
          assigned.set(index, text);

          for (let step = previous.get(text); step; step = previous.get(step.text))
            assigned.set(step.index, step.text);

          return true;
        }

        if (!queue.has(owner)) {
          previous.set(owner, { index, text });
          queue.add(owner);
        }
      }

    return false;
  }

  return expected.find((text) => !match(text));
}

export function verifyDiagnostics(
  expected: readonly Diagnostic[],
  received: readonly Diagnostic[],
) {
  const actual = Map.groupBy(received, identity);

  for (const [key, items] of Map.groupBy(expected, identity)) {
    const found = actual.get(key) ?? [];

    if (items.length !== found.length)
      assert.fail(`Expected ${items.length} occurrences of ${key}. Received ${found.length}.`);

    // Unconstrained expectations consume whatever remains after matching help.
    const missing = missingHelp(
      items.flatMap((item) => (item.help ? [item.help] : [])),
      found,
    );

    if (missing) {
      const sample = found.slice(0, 3).map((item) => item.help?.slice(0, 300));
      assert.fail(
        `Expected distinct help matching ${JSON.stringify(missing)} for ${key}. Received ${JSON.stringify(sample)}.`,
      );
    }

    actual.delete(key);
  }

  if (actual.size)
    assert.fail(
      `Unexpected Oxlint errors. ${JSON.stringify(actual.values().next().value?.slice(0, 3))}`,
    );
}
