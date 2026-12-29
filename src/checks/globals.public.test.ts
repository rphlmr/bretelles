import assert from "node:assert/strict";
import { test } from "node:test";

import { defineRules, noGlobals } from "../plugin.ts";
import { visitFixture } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

await test("Host effects include aliases and static bindings and exclude local names, declarations and erased reads", () => {
  using fixture = createFixture({
    files: {
      "core/view.ts": [
        "fetch('/a');",
        "function local(fetch: () => void) { fetch(); }",
        "const host = globalThis;",
        "host.setTimeout(doWork);",
        "const { fetch: download } = window;",
        'self.navigator["sendBeacon"]("/event");',
        'window["navigator.sendBeacon"]();',
        "type Timer = typeof setTimeout;",
        "export const example = () => ({ fetch() {} }).fetch();",
      ].join("\n"),
      "core/declare.ts": "declare function fetch(): void;",
      "core/adapter.ts": "window.fetch('/port');",
      "other.ts": "fetch('/b');",
    },
  });
  const rules = defineRules({
    host: {
      guideline: "Inject host services through the calling adapter.",
      create: noGlobals({
        from: (file, project) => project.files.has(file) && file.startsWith("core/"),
        except: "core/adapter.ts",
        names: ["fetch", "setTimeout", "navigator.sendBeacon"],
      }),
    },
  });
  const result = visitFixture(rules, { root: fixture.root });
  assert.deepEqual(
    result.map((f) => [f.at.file, f.at.line, f.message]),
    [
      ["core/view.ts", 1, "Uses global fetch."],
      ["core/view.ts", 4, "Uses global setTimeout."],
      ["core/view.ts", 5, "Uses global fetch."],
      ["core/view.ts", 6, "Uses global navigator.sendBeacon."],
    ],
  );
  assert.throws(() => noGlobals({ names: ["a..b"] }));
  assert.throws(() => noGlobals({ names: [] }));
});
