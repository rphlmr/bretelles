import assert from "node:assert/strict";
import { test } from "node:test";

import { defineBretelles } from "./index.ts";
import { oxlint } from "./adapters/oxlint.ts";

await test("configuration requires a native linter and rejects legacy rules even alongside one", () => {
  const lint = oxlint({});
  const config = defineBretelles({ linters: [lint] });
  assert.equal(config.linters[0], lint);
  assert.equal(config.strict, true);
  assert.equal("rules" in config, false);
  assert.deepEqual(defineBretelles(config), config);

  // @ts-expect-error Standalone rules no longer have an executor.
  assert.throws(() => defineBretelles({ rules: [] }), /native plugin/);
  // @ts-expect-error A legacy rule must not be silently skipped.
  assert.throws(() => defineBretelles({ linters: [lint], rules: [] }), /native plugin/);
  // @ts-expect-error A linter is required even if there is no guidance.
  assert.throws(() => defineBretelles({}), /at least one linter/);
  // @ts-expect-error A configured list cannot be empty.
  assert.throws(() => defineBretelles({ linters: [] }), /at least one linter/);
  // @ts-expect-error Unknown settings should fail at load time.
  assert.throws(() => defineBretelles({ linters: [lint], presets: [] }), /Unknown config key/);
  assert.throws(
    // @ts-expect-error Limit the source config to discovery and selection options.
    () => defineBretelles({ linters: [lint], sources: { edits: {} } }),
    /Unknown source option/,
  );
});
