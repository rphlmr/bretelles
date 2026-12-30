import { checkCalls, checkImports, checkNested, checkProject } from "../helpers/plugin.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { checkJson, config, createConsumer, success } from "../helpers/consumer.mjs";

const file = "src/adapter.js";
const version = spawnSync("bun", ["--no-install", "--version"], { encoding: "utf8" });
const [major, minor] = (version.stdout ?? "").split(".").map(Number);
const available = version.status === 0 && (major > 1 || (major === 1 && minor >= 5));
const skip =
  !available && process.env.BRETELLES_TEST_BUN !== "1" && "Bun 1.5+ is required for native lint.";

function program(options = {}) {
  return `import {bun} from "bretelles/bun";
    export default {linters:[bun({"max-params":{guideline:"Use named properties."}},${JSON.stringify(options)})]};`;
}

await test("Bun integration", { skip }, async (t) => {
  assert.ok(available, "Install Bun 1.5+ to run the Bun integration suite.");
  using app = createConsumer();
  const { cwd, write, cli, types } = app;
  write(
    "package.json",
    JSON.stringify({
      private: true,
      type: "module",
      scripts: {
        lint: "exit 77",
        verify: "bretelles check --json src/adapter.js",
        native: "bun --no-install lint --no-script --format=json site/pages/home.js",
      },
    }),
  );
  write(file, "export function send(a,b,c){return a+b+c;}");
  write("src/other.js", "export const valid = 1;");
  write(
    "eslint.config.ts",
    `export default [{rules:{"max-params":["error",{max:2}], "no-alert":"off"}}] as const;`,
  );
  write(
    "oxlint.config.ts",
    `export default {rules:{"max-params":["error",{max:2}]},categories:{correctness:"off"}} as const;`,
  );

  await t.test("strict covers both native report formats", () => {
    const target = "src/strict.js";
    write(
      target,
      "// eslint-disable-next-line max-params\nexport function send(a,b,c){return a+b+c;}",
    );

    for (const flavor of ["eslint", "oxlint"]) {
      write(config, program({ flavor }));
      const data = checkJson(app, { files: [target], status: 1 });
      assert.deepEqual(
        data.issues.map(({ rule }) => rule),
        ["bretelles/no-lint-disable"],
      );
    }

    write(target, '/* eslint max-params: "off" */\nexport function send(a,b,c){return a+b+c;}');

    for (const flavor of ["eslint", "oxlint"]) {
      write(config, program({ flavor }));
      const data = checkJson(app, { files: [target], status: 1 });
      assert.deepEqual(
        data.issues.map(({ rule }) => rule),
        [flavor === "eslint" ? "bretelles/no-lint-disable" : "max-params"],
      );
    }

    write(target, "export {};");
  });

  await t.test("uses the requested flavor when both native configs and a lint script exist", () => {
    write(config, program({ flavor: "eslint" }));
    success(types());
    const [flat] = checkJson(app, { files: [file], status: 1 }).issues;
    assert.equal(flat.linter, "bun");
    assert.equal(flat.guideline, "Use named properties.");
    assert.equal(flat.original.ruleId, "max-params");
    write(config, program({ flavor: "oxlint" }));
    const [ox] = checkJson(app, { files: [file], status: 1 }).issues;
    assert.equal(ox.original.code, "eslint(max-params)");
    assert.equal(ox.guideline, "Use named properties.");
    const clean = checkJson(app, { files: ["src/other.js"] });
    assert.equal(clean.configWarnings, undefined);
    write(
      config,
      `${program()}
      import type {BunRuleName} from "bretelles/bun";
      import type native from "./eslint.config.ts";
      const names: BunRuleName<typeof native>[] = ["max-params","no-breakpoint"];
    `,
    );
    const invalid = types();
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stdout, /Type '"no-breakpoint"'/);
    assert.doesNotMatch(invalid.stdout, /Type '"max-params"'/);
  });

  await t.test("loads bunfig.toml and warns on disabled rules", () => {
    for (const name of ["oxlint", "eslint"])
      renameSync(join(cwd, `${name}.config.ts`), join(cwd, `previous-${name}.ts`));

    write(
      "bunfig.toml",
      `[lint.rules]
"max-params" = ["error", {max=2}]
"no-console" = "off"
`,
    );
    write(config, program());
    assert.match(cli("check", file).stdout, /Use named properties/);
    write(config, program().replace("max-params", "no-console"));
    const inactive = cli("check", "src/other.js");
    success(inactive);
    assert.match(inactive.stderr, /warning.*no-console/);
  });

  await t.test("runs the installed CLI via bun run and bun --bun run", () => {
    write(file, "export const valid = 1;");
    write(config, program());

    for (const flags of [[], ["--bun"]]) {
      const result = spawnSync("bun", [...flags, "run", "verify"], {
        cwd,
        encoding: "utf8",
        timeout: 10000,
      });
      const data = JSON.parse(success(result));
      assert.equal(data.checked, 0);
      assert.equal(data.linters[0].checked, 1);
    }
  });
  await t.test("checks calls and lexical bindings with the native parser", () => {
    checkCalls(app, "bun");
  });

  await t.test("loads the project plugin directly from bunfig.toml", () => {
    write(
      "bunfig.toml",
      `[lint]
plugins = ["./shop.mjs"]

[lint.rules]
"shop/boundary" = "error"
`,
    );
    checkImports(app, { adapter: "bun" });
  });

  await t.test("Bun discovers bunfig plugins alongside the selected config flavor", () => {
    write(
      "eslint.config.mjs",
      `import plugin from "./shop.mjs";
      export default [{plugins:{desk:plugin},rules:{"desk/boundary":"error"}}];`,
    );
    write(
      "oxlint.config.ts",
      `export default {
      jsPlugins:[{name:"store",specifier:"./shop.mjs"}], rules:{"store/boundary":"error"}
    };`,
    );

    write("ui/view.js", 'import "../storage/query.js";');

    for (const [flavor, alias] of [
      ["eslint", "desk"],
      ["oxlint", "store"],
    ]) {
      write(
        config,
        `import {bun} from "bretelles/bun";
        export default {strict:false, linters:[bun({}, {flavor:"${flavor}"})]};`,
      );
      const rules = JSON.parse(success(cli("rules", "--json"))).rules;
      assert.deepEqual(
        rules.map(({ name }) => name).toSorted(),
        [`bun/${alias}/boundary`, "bun/shop/boundary"].toSorted(),
      );
      const result = checkJson(app, { files: ["ui/view.js"], status: 1 });
      assert.ok(result.issues.some((issue) => issue.rule === `${alias}/boundary`));
      assert.ok(result.issues.every((issue) => issue.guideline === "Use the shared package."));
    }

    renameSync(join(cwd, "oxlint.config.ts"), join(cwd, "previous-plugin-oxlint.ts"));
    renameSync(join(cwd, "eslint.config.mjs"), join(cwd, "previous-plugin-eslint.mjs"));
  });

  await t.test(
    "Bun reports a missing registration on its declaration when checking the registry",
    () => {
      write(
        "bunfig.toml",
        `[lint]
plugins = ["./shop.mjs"]
[lint.rules]
"shop/routes" = "error"
`,
      );
      checkProject(app, "bun");

      // A direct linter invocation has no precomputed snapshot.
      write("site/app.js", "export const routes = { main: [] };");
      const direct = spawnSync("bun", ["--bun", "run", "native"], {
        cwd,
        encoding: "utf8",
      });
      assert.equal(direct.status, 1, direct.stderr);
      const [issue] = JSON.parse(direct.stdout)[0].messages;
      assert.equal(issue.ruleId, "shop/routes");
      assert.equal(issue.message, "home occurs 0 times in routes.");

      const configOnly = checkJson(app, { files: [config] });
      assert.equal(configOnly.checked, 0);
      assert.equal(configOnly.linters[0].checked, 1);
      assert.deepEqual(configOnly.issues, []);
    },
  );

  await t.test("finds incoming violations from nested configs and respects native ignores", () => {
    for (const flavor of ["oxlint", "eslint"]) checkNested(app, { adapter: "bun", flavor });
  });
});
