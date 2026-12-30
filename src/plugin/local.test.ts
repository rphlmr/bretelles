import assert from "node:assert/strict";
import { test } from "node:test";
import { visitFixture } from "../../test/helpers/visits.ts";
import { defineRules, maxParameters } from "../plugin.ts";
import { mayHaveExternalSignature } from "../signatures.ts";
import { createFixture } from "../testing.ts";

await test("maxParameters partitions only over-limit signatures using the project's caller policy", () => {
  using fixture = createFixture({
    files: {
      "api.ts": [
        "function pair(this: Service, a, b) {}",
        "function local(a, b, c) {}",
        "interface BillingEndpoints { pay: (a:A,b:B,c:C)=>void }",
        "const reply: typeof handler = (a,b,c) => 0;",
        "interface Local { save: (a:A,b:B,c:C)=>void }",
      ].join("\n"),
    },
  });
  const inspected: string[] = [];
  const parameters = maxParameters({
    max: 2,
    isExternal(signature) {
      inspected.push(signature.name);
      return (
        mayHaveExternalSignature(signature) ||
        (signature.functionType && signature.interfaceName?.endsWith("Endpoints") === true)
      );
    },
  });
  const checks = defineRules({
    local: { guideline: "Use named parameters.", rule: parameters.internal },
    contract: { guideline: "Check the caller.", rule: parameters.external },
  });
  const findings = visitFixture(checks, { root: fixture.root });
  assert.deepEqual(inspected.toSorted(), ["local", "pay", "reply", "save"]);
  assert.deepEqual(
    findings
      .toSorted((a, b) => a.at.line - b.at.line)
      .map(({ at, rule, message }) => [at.line, rule, message]),
    [
      [2, "local", "local takes 3 parameters."],
      [3, "contract", "pay takes 3 parameters."],
      [4, "contract", "reply takes 3 parameters."],
      [5, "local", "save takes 3 parameters."],
    ],
  );
});

await test("maxParameters rejects invalid limits and asynchronous classification", () => {
  for (const max of [-1, 0.5, Infinity])
    assert.throws(() => maxParameters({ max, isExternal: () => false }), /max/);

  assert.throws(
    () => Reflect.apply(maxParameters, undefined, [{ max: 1, isExternal: async () => true }]),
    /synchronous/,
  );
});
