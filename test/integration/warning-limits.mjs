import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bunTests } from "../helpers/consumer.mjs";

export function registerWarningTests({ fixture, cli, command, installed, oxlint, runLint }) {
  const db = "src/server/db.js";
  const caller = "src/loaders/cart.js";
  const limit = { kind: "warning-limit", limit: 0, count: 1, includesReviews: true };
  const warningFiles = {
    [db]: "export const db = {}; debugger;",
    [caller]: 'import "../server/db.js"; alert("loading");',
  };
  const policy = {
    categories: { correctness: "off" },
    jsPlugins: [{ name: "policy", specifier: "@acme/eslint-plugin-guard" }],
    rules: { "policy/no-raw-db": "error", "no-debugger": "warn", "no-alert": "error" },
  };

  test("Oxlint still denies a selected warning next to an unrelated incoming error", () => {
    const config = {
      ...installed,
      files: {
        ...warningFiles,
        ".oxlintrc.json": JSON.stringify({ ...policy, options: { denyWarnings: true } }),
      },
    };
    const selected = runLint(oxlint(), { ...config, scope: [db] });
    assert.deepEqual(
      selected.findings.map(({ rule }) => rule),
      ["no-debugger"],
    );
    assert.equal(selected.failed, true);
    assert.deepEqual(selected.failure, limit);
    const full = runLint(oxlint(), config);
    assert.deepEqual(full.findings.map(({ rule }) => rule).toSorted(), ["no-alert", "no-debugger"]);
    assert.equal(full.failed, true);
    assert.equal(full.failure, undefined);
  });

  for (const host of ["oxlint", "bun"]) {
    test(
      `${host} counts only selected warnings against inherited native limits, including reviews`,
      host === "bun" ? bunTests() : {},
      () => {
        const base = "base.json";
        const root = { ...policy, extends: ["./team.jsonc", "./workspace.jsonc"] };
        using app = fixture({
          ...warningFiles,
          "bretelles.config.mts": `import {${host}} from "bretelles/${host}";
            export default {linters:[${host}({"no-debugger":{guideline:"Check the debugging workflow."}},
              {denyWarnings:true,reviewWarnings:["no-debugger"]})]};`,
          ".oxlintrc.json": JSON.stringify(root),
          [base]: JSON.stringify({ options: { maxWarnings: 0 } }),
          "team.jsonc": JSON.stringify({
            extends: ["./base.json"],
            options: { maxWarnings: 2 },
          }),
          "workspace.jsonc": JSON.stringify({ extends: ["./base.json"] }),
        });
        function check(expected, reviews) {
          const result = cli(app.root, ["check", db]);
          assert.equal(result.status, expected, result.stderr + result.stdout);
          const data = JSON.parse(result.stdout);
          assert.deepEqual(data.issues, []);
          assert.deepEqual(data.warnings, []);
          assert.equal(data.reviews.length, reviews);
          assert.equal(data.linters[0].failed, !!expected);
          assert.deepEqual(data.linters[0].failure, expected ? limit : undefined);
        }
        check(1, 1);
        const human = command({ root: app.root, args: ["check", db] });
        assert.equal(human.status, 1);
        assert.match(
          human.stdout,
          new RegExp(`${host}.*1 warning.*limit.*0.*1 review.*--details`, "i"),
        );
        const discovery = cli(app.root, ["discover", db]);
        assert.equal(discovery.status, 0, discovery.stderr);
        assert.deepEqual(JSON.parse(discovery.stdout).linters[0].failure, limit);
        writeFileSync(join(app.root, caller), 'import "../server/db.js"; debugger;');
        writeFileSync(join(app.root, db), "export const db = {};");
        check(0, 0);
        writeFileSync(join(app.root, db), warningFiles[db]);
        writeFileSync(join(app.root, base), JSON.stringify({ options: { maxWarnings: 1 } }));
        check(0, 1);

        if (host === "bun") {
          writeFileSync(join(app.root, "bunfig.toml"), "[lint]\nmaxWarnings = 0\n");
          check(1, 1);
        }
      },
    );
  }

  test("Bun applies its TOML warning limit with the ESLint flavor", bunTests(), () => {
    using app = fixture({
      ...warningFiles,
      "bretelles.config.mts":
        'import {bun} from "bretelles/bun"; export default {linters:[bun()]};',
      "bunfig.toml": '[lint]\nflavor = "eslint"\ndenyWarnings = true\n',
      "eslint.config.mjs": `import policy from "@acme/eslint-plugin-guard";
        export default [{plugins:{policy},rules:${JSON.stringify(policy.rules)}}];`,
    });
    const result = cli(app.root, ["check", db]);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    const data = JSON.parse(result.stdout);
    assert.deepEqual(data.issues, []);
    assert.deepEqual(data.linters[0].failure, limit);
    assert.deepEqual(
      data.warnings.map(({ rule }) => rule),
      ["no-debugger"],
    );
  });
}
