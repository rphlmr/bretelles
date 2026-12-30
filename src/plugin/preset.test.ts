import assert from "node:assert/strict";
import { test } from "node:test";
import { definePlugin, definePreset, defineRules } from "../plugin.ts";

const rule = { guideline: "Use a loader.", rule: { create: () => ({}) } };
const guard = definePlugin({
  name: "@team/eslint-plugin-guard",
  rules: defineRules({ db: rule, retry: rule, 0: rule }),
});

await test("presets keep only selected keys and isolate each host's native tuples", () => {
  const tuple: ["error", { max: number }] = ["error", { max: 2 }];
  const recommended = definePreset(guard, { db: tuple, 0: 1 });
  const alias = recommended("policy");
  alias["policy/db"][1] = { max: 4 };
  tuple[1] = { max: 6 };
  const defaults = recommended();
  const numeric: 1 = defaults["@team/guard/0"];
  assert.equal(numeric, 1);
  assert.deepEqual(defaults, { "@team/guard/db": ["error", { max: 2 }], "@team/guard/0": 1 });
  assert.deepEqual(recommended("policy"), { "policy/db": ["error", { max: 2 }], "policy/0": 1 });
  const strict = definePreset(guard, { retry: ["warn", { mode: "strict" }] } as const);
  const setting: ["warn", { mode: "strict" }] = strict()["@team/guard/retry"];
  assert.deepEqual(setting, ["warn", { mode: "strict" }]);
});

await test("JavaScript authors get an error at the preset definition or registration", () => {
  for (const id of ["unknown", "@team/guard/db", "toString"]) {
    assert.throws(
      () => Reflect.apply(definePreset, null, [guard, { [id]: "error" }]),
      /Unknown rule/,
    );
  }

  for (const value of ["warning", 3, [], ["deny"], null, undefined]) {
    assert.throws(
      () => Reflect.apply(definePreset, null, [guard, { db: value }]),
      /Invalid severity/,
    );
  }

  const recommended = definePreset(guard, { db: "error" });

  for (const name of ["", "invalid alias", "a/b", "eslint-plugin-guard"]) {
    assert.throws(() => recommended(name), /short plugin namespace/);
  }
});
