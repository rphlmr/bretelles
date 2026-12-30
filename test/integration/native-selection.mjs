import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bunTests, success } from "../helpers/consumer.mjs";

const eslintConfig =
  'import {eslint} from "bretelles/eslint";export default {strict:false, linters:[eslint()]};';

const boundaryConfig = (text, severity) => `
    import {definePlugin, defineRules, noImports} from "bretelles/plugin";
    const policy=definePlugin({name:"guard",sources:{include:["src/**"]},rules:defineRules({
      boundary:{ guideline:${JSON.stringify(text)}, rule:noImports({from:"src/views/**",to:"src/server/**"}) }
    })});
    export default [{plugins:{policy},rules:{"policy/boundary":"${severity}"}}];
  `;

// These scenarios share one packed SDK and plugin, but each gets a fresh checkout.
export function registerSelectionTests({ fixture, cli, files, installed, oxlint, runLint }) {
  test("a shared ESLint preset can export its flat config and adapter together", () => {
    const file = "src/react.js";
    using app = fixture({
      "node_modules/@acme/conventions/package.json": JSON.stringify({
        name: "@acme/conventions",
        type: "module",
        exports: "./index.js",
      }),
      "node_modules/@acme/conventions/index.js": `
        import {eslint} from "bretelles/eslint";
        import guard from "@acme/eslint-plugin-guard";
        export default [{plugins:{shop:guard},rules:{"shop/no-retry":"warn"}}];
        export const adapter=eslint({}, {denyWarnings:true,reviewWarnings:["shop/no-retry"]});`,
      "eslint.config.mjs": 'export {default} from "@acme/conventions";',
      "bretelles.config.ts":
        'import {adapter} from "@acme/conventions"; export default {linters:[adapter]};',
      [file]: 'import {useEffect} from "react"; useEffect(()=>op.retry(), []);',
    });
    const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
    const advice = lookup.rules.find((entry) => entry.name === "eslint/shop/no-retry");
    assert.equal(advice?.severity, "warning");
    assert.equal(advice.review, true);
    const report = JSON.parse(success(cli(app.root, ["check", file])));
    assert.deepEqual(
      report.reviews.map(({ rule, guideline }) => [rule, guideline]),
      [["shop/no-retry", "Allow retry only when requested."]],
    );
    assert.deepEqual(report.issues, []);
  });

  test("custom adapter coverage must account for each targeted path across hosts", () => {
    const config = "bretelles.config.ts";
    const page = "app/page.ts";
    const main = "api/main.js";
    using app = fixture({ [page]: "", [main]: "" });

    function adapters(...reports) {
      writeFileSync(
        join(app.root, config),
        `export default {
        linters:${JSON.stringify(reports)}.map((report,i)=>({
          name:"host"+i, supportsStrict:true,
          run:()=>({failed:false,findings:[],...report}),
        })),
      };`,
      );
    }

    function incomplete(...args) {
      const result = cli(app.root, args);
      assert.equal(result.status, 2, result.stderr + result.stdout);

      return result.stderr;
    }

    adapters({ checked: 0 });
    assert.match(incomplete("check"), /checked no files/i);
    assert.match(incomplete("check", page), /host0.*checkedFiles/);
    adapters({ checked: 1, checkedFiles: [page] }, { checked: 0 });
    success(cli(app.root, ["check"]));
    assert.match(incomplete("discover", page), /host1.*checkedFiles/);
    adapters({ checked: 2, checkedFiles: [page, page] }, { checked: 0, checkedFiles: [] });
    success(cli(app.root, ["check", "app", page]));
    assert.match(incomplete("check", page, main), /api\/main\.js/);
    adapters({ checked: 2, checkedFiles: [page, main] }, { checked: 1, checkedFiles: [main] });
    success(cli(app.root, ["check", "app", "api", main]));
  });

  test("runLint rejects incomplete custom adapter contracts without requiring physical files", () => {
    const file = "virtual/[id].ts";
    function run(report) {
      return runLint(
        { name: "virtual", run: () => ({ failed: false, findings: [], ...report }) },
        { files: {}, scope: ["virtual", file] },
      );
    }

    assert.throws(() => run({ checked: 1 }), /checkedFiles/);
    assert.throws(() => run({ checked: 1, checkedFiles: [file, "other.ts"] }), /checkedFiles/);
    assert.throws(() => run({ checked: 1, checkedFiles: "file" }), /checkedFiles/);

    for (const checked of [NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      assert.throws(() => run({ checked, checkedFiles: [file] }), /checked/);

    for (const path of [
      "",
      ".",
      "..",
      "lib/",
      "lib/.",
      "lib/..",
      "../outside.ts",
      "/root.ts",
      "C:bad.ts",
      "\\\\root\\share",
      "bad\0.ts",
      false,
    ])
      assert.throws(() => run({ checked: 2, checkedFiles: [file, path] }), /checkedFiles/);

    const result = run({ checked: 2, checkedFiles: [`./${file}`, file, "extra.js"] });
    assert.deepEqual(result.checkedFiles, [file]);
  });

  for (const host of ["oxlint", "bun"]) {
    const options = host === "bun" ? bunTests() : {};
    const config = `import {${host}} from "bretelles/${host}";
      export default {linters:[${host}({"no-debugger":{guideline:"Remove breakpoints."}},${host === "bun" ? '{flavor:"oxlint"}' : "{}"})]};`;
    const file = "src/views/cart.js";
    const target = "src/db.js";
    const settings = { categories: { correctness: "off" }, rules: { "no-debugger": "error" } };

    test(
      `${host} reopens only a gitignored file explicitly requested during an indexed check`,
      options,
      () => {
        const native = {
          ...settings,
          jsPlugins: ["./lint.mjs"],
          rules: { ...settings.rules, "views/inspect": "error" },
        };
        using app = fixture({
          "bretelles.config.ts": config,
          ".gitignore": "node_modules/\nsrc/views/\n",
          ".oxlintrc.json": JSON.stringify(native),
          "lint.mjs": `import {definePlugin, defineRules, onProject} from "bretelles/plugin";
          export default definePlugin({ name:"views", sources:{include:["src/**"]}, rules:defineRules({
            inspect:{guideline:"Inspect the project.",rule:onProject(()=>[])},
          }) });`,
          [file]: "debugger;",
          [target]: "debugger;",
          "src/views/other.js": "debugger;",
        });
        const inspect = (...paths) => {
          const result = cli(app.root, ["check", ...paths]);
          assert.equal(result.status, 1, result.stderr + result.stdout);
          const { issues, linters } = JSON.parse(result.stdout);
          assert.deepEqual(
            issues.map((issue) => issue.at.file).toSorted(),
            paths.toSorted((a, b) => a.localeCompare(b)),
          );

          return linters[0].checked;
        };
        const ordinary = inspect(target);
        assert.equal(inspect(file), ordinary + 1);
        assert.equal(inspect(target, file), ordinary + 1);
        writeFileSync(
          join(app.root, ".oxlintrc.json"),
          JSON.stringify({
            ...native,
            ignorePatterns: ["src/views/**"],
          }),
        );

        for (const args of [
          ["rules", "--file", file],
          ["check", file],
        ]) {
          const result = cli(app.root, args);
          assert.equal(result.status, 2, result.stderr + result.stdout);
          assert.match(result.stderr, /No linter covers|checked no files/);
        }
      },
    );

    test(
      `${host} limits explicit Oxlint rule lookup to the requested file's configs`,
      options,
      () => {
        using app = fixture({
          "bretelles.config.ts": config,
          ".oxlintrc.json": JSON.stringify(settings),
          "unrelated/.oxlintrc.json": "{invalid",
          "unrelated/example.js": "debugger;",
          [file]: "debugger;",
        });
        const result = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
        assert.equal(
          result.rules.find((entry) => entry.name === `${host}/no-debugger`)?.status,
          "enabled",
        );
      },
    );
  }

  for (const host of ["eslint", "bun"]) {
    test(
      `${host} refuses a parent ESLint config before it executes outside the checkout`,
      host === "bun" ? bunTests() : {},
      () => {
        const local = "web/src/app.js";
        using app = fixture({
          "eslint.config.mjs":
            'import {writeFileSync} from "node:fs"; writeFileSync(new URL("./outside",import.meta.url),"loaded"); export default [];',
          "work/bretelles.config.ts":
            host === "bun"
              ? 'import {bun} from "bretelles/bun"; export default {linters:[bun({}, {flavor:"eslint"})]};'
              : eslintConfig,
          "work/other.js": "debugger;",
          "work/web/eslint.config.mjs": 'export default [{rules:{"no-debugger":"error"}}];',
          [`work/${local}`]: "debugger;",
        });
        const root = join(app.root, "work");
        const requests = [["rules", "--file", "other.js"], ["check", "other.js"], ["check"]];

        if (host === "bun") requests.push(["rules", "--file", local]);
        else {
          success(cli(root, ["rules", "--file", local]));
          const result = cli(root, ["check", local]);
          assert.equal(result.status, 1, result.stderr + result.stdout);
          assert.equal(JSON.parse(result.stdout).issues[0]?.rule, "no-debugger");
        }

        for (const args of requests) {
          const result = cli(root, args);
          assert.equal(result.status, 2, result.stderr + result.stdout);
          assert.match(result.stderr, /eslint\.config\.mjs.*outside.*checkout/i);
          assert.equal(existsSync(join(app.root, "outside")), false);
        }
      },
    );
  }

  test("Oxlint inventory failures include the native plugin error on stdout", () => {
    const file = "src/views/cart.js";
    using app = fixture({
      ...files,
      "bretelles.config.ts":
        'import {oxlint} from "bretelles/oxlint"; export default {linters:[oxlint()]};',
      ".oxlintrc.json": JSON.stringify({
        jsPlugins: ["@acme/eslint-plugin-guard/short"],
        rules: { "@acme/guard/renamed": "error" },
      }),
    });
    const result = cli(app.root, ["rules", "--file", file]);
    assert.equal(result.status, 2, result.stderr + result.stdout);
    assert.match(result.stderr, /renamed.*not found.*@acme\/guard/i);
  });

  test(
    "Bun inherited overrides apply after root settings and before local overrides",
    bunTests(),
    () => {
      using app = fixture({
        "bretelles.config.ts":
          'import {bun} from "bretelles/bun"; export default {linters:[bun({"no-debugger":{guideline:"Remove breakpoints."}}, {flavor:"oxlint"})]};',
        "configs/base.json": JSON.stringify({
          overrides: [{ files: ["*.js"], rules: { "no-debugger": "error" } }],
        }),
        ".oxlintrc.json": JSON.stringify({
          extends: ["./configs/base.json"],
          categories: { correctness: "off" },
          rules: { "no-debugger": "off" },
          overrides: [{ files: ["./*.js"], rules: { "no-debugger": "warn" } }],
        }),
        "app.js": "debugger;",
        "src/app.js": "debugger;",
      });

      for (const [file, severity] of [
        ["src/app.js", "error"],
        ["app.js", "warning"],
      ]) {
        const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
        assert.equal(
          lookup.rules.find(({ name }) => name === "bun/no-debugger")?.severity,
          severity,
        );
        const result = cli(app.root, ["check", file]);
        assert.equal(result.status, severity === "error" ? 1 : 0, result.stderr + result.stdout);
        const { issues, warnings } = JSON.parse(result.stdout);
        assert.deepEqual(
          [...issues, ...warnings].map(({ rule }) => rule),
          ["no-debugger"],
        );
      }

      writeFileSync(join(app.root, "bunfig.toml"), '[lint.rules]\n"no-debugger"="off"\n');
      const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", "src/app.js"])));
      assert.equal(lookup.rules.find(({ name }) => name === "bun/no-debugger")?.status, "disabled");
      const result = JSON.parse(success(cli(app.root, ["check", "src/app.js"])));
      assert.deepEqual([...result.issues, ...result.warnings], []);
    },
  );

  test("Bun alias settings follow the detected or explicit Oxlint flavor", bunTests(), () => {
    const file = "src/App.jsx";
    const id = "react-hooks/rules-of-hooks";
    using app = fixture({
      ".oxlintrc.json": JSON.stringify({
        categories: { correctness: "off" },
        plugins: ["react"],
        rules: { [id]: "warn" },
      }),
      [file]:
        'import React from "react";export function App(){ if (flag) React.useEffect(() => {}, []);return null; }',
    });

    for (const flavor of [undefined, "oxlint"]) {
      writeFileSync(
        join(app.root, "bretelles.config.ts"),
        `
        import {bun} from "bretelles/bun";
        export default {linters:[bun({"${id}":{guideline:"Check hook usage."}}, ${JSON.stringify({ flavor, denyWarnings: true, reviewWarnings: [id] })})]};
      `,
      );
      const lookup = JSON.parse(success(cli(app.root, ["rules", "--file", file])));
      assert.equal(lookup.rules.find((entry) => entry.name === `bun/${id}`)?.status, "enabled");
      const result = JSON.parse(success(cli(app.root, ["check", file])));
      assert.deepEqual(
        result.reviews.map(({ rule }) => rule),
        [id],
      );
      assert.equal(result.configWarnings, undefined);
    }
  });

  test("ESLint owns its independent react and react-hooks plugin aliases", () => {
    const page = "src/views/cart.js";
    using app = fixture({
      ...files,
      "bretelles.config.ts": `import {eslint} from "bretelles/eslint";
        export default {linters:[eslint({
          "react/no-raw-db": {guideline:"First."},
          "react-hooks/no-raw-db": {guideline:"Second."},
        }, {reviewWarnings:["react-hooks/no-raw-db"]})]};`,
      "eslint.config.mjs": `import guard from "@acme/eslint-plugin-guard";
        export default [{plugins:{react:guard,"react-hooks":guard},rules:{"react/no-raw-db":"warn","react-hooks/no-raw-db":"warn"}}];`,
    });
    const data = JSON.parse(success(cli(app.root, ["check", page])));
    assert.deepEqual(
      data.warnings.map(({ rule, guideline }) => [rule, guideline]),
      [["react/no-raw-db", "First."]],
    );
    assert.deepEqual(
      data.reviews.map(({ rule, guideline }) => [rule, guideline]),
      [["react-hooks/no-raw-db", "Second."]],
    );
  });

  test("targeted migration routes JS and TS separately while keeping incoming reports and coverage", () => {
    const page = "src/views/cart.js";
    const target = "src/server/db.ts";
    const extra = "src/ignored.ts";
    const config = {
      "bretelles.config.ts": `
      import {oxlint} from "bretelles/oxlint";
      import {eslint} from "bretelles/eslint";
      export default {strict:false, sources:{include:["src/**"]},linters:[
        eslint({}, {files:["**/*.js"]}), oxlint({}, {files:["**/*.ts"]})
      ]};`,
      "eslint.config.mjs": `import guard from "@acme/eslint-plugin-guard";
      export default [{files:["**/*.js"],plugins:{policy:guard},rules:{"policy/no-raw-db":"error","no-debugger":"error"}}];`,
      ".oxlintrc.json": JSON.stringify({
        categories: { correctness: "off" },
        ignorePatterns: [extra],
        rules: { "no-debugger": "error" },
      }),
      [page]: 'import "../server/db.ts"; debugger;',
      [target]: "export const db:number = 1;",
      [extra]: "export {};",
      "src/server/other.ts": "export {};",
      "src/readme.md": "Not a source.",
    };
    using app = fixture(config);
    const incoming = cli(app.root, ["check", target]);
    assert.equal(incoming.status, 1, incoming.stderr + incoming.stdout);
    const data = JSON.parse(incoming.stdout);
    assert.deepEqual(
      data.linters.map((l) => [l.name, l.checked]),
      [
        ["eslint", 1],
        ["oxlint", 1],
      ],
    );
    assert.deepEqual(
      data.issues.map((i) => [i.rule, i.at.file]),
      [["policy/no-raw-db", page]],
    );
    assert.equal(data.index.selected, 1);
    writeFileSync(
      join(app.root, page),
      `// eslint-disable-next-line policy/no-raw-db\n${config[page]}`,
    );
    assert.deepEqual(JSON.parse(success(cli(app.root, ["check", target]))).issues, []);
    const options = "bretelles.config.ts";
    writeFileSync(join(app.root, options), config[options].replace("strict:false", "strict:true"));
    const hidden = cli(app.root, ["check", target]);
    assert.equal(hidden.status, 1, hidden.stderr + hidden.stdout);
    assert.deepEqual(
      JSON.parse(hidden.stdout).issues.map(({ rule, at }) => [rule, at.file, at.line]),
      [
        ["bretelles/no-inline-config", page, 1],
        ["policy/no-raw-db", page, 2],
      ],
    );
    writeFileSync(join(app.root, page), config[page]);
    writeFileSync(join(app.root, options), config[options]);
    const onlyTs = JSON.parse(success(cli(app.root, ["check", "src/server/other.ts"])));
    assert.deepEqual(
      onlyTs.linters.map((l) => l.checked),
      [0, 1],
    );
    const mixed = cli(app.root, ["check", "src"]);
    assert.equal(mixed.status, 1, mixed.stderr + mixed.stdout);
    assert.deepEqual(
      JSON.parse(mixed.stdout)
        .issues.map((i) => i.rule)
        .toSorted(),
      ["no-debugger", "policy/no-raw-db"],
    );

    for (const missing of [extra, "src/readme.md", "missing.js"]) {
      const uncovered = cli(app.root, ["check", target, missing]);
      assert.equal(uncovered.status, 2, uncovered.stderr + uncovered.stdout);
      assert.ok(uncovered.stderr.includes(missing), uncovered.stderr);
    }

    assert.throws(
      () =>
        runLint(oxlint({}, { files: ["**/*.ts"] }), {
          ...installed,
          files: config,
          scope: [page],
          strict: false,
        }),
      /checked no files/,
    );
  });

  test("the reporter's nested config supplies the guideline, severity and origin for a shared ID", () => {
    const view = "src/views/cart.js";
    const detail = "src/views/nested/detail.js";
    const target = "src/server/db.js";
    using app = fixture({
      "bretelles.config.ts":
        'import {eslint} from "bretelles/eslint";export default {strict:false, linters:[eslint()]};',
      "eslint.config.mjs": boundaryConfig("Use a loader.", "warn"),
      "src/views/nested/eslint.config.mjs": boundaryConfig("Use the approved endpoint.", "error"),
      [target]: "export {};",
      [view]: 'import "../server/db.js";',
      [detail]: 'import "../../server/db.js";',
    });
    const result = cli(app.root, ["check", target]);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    const { issues, warnings } = JSON.parse(result.stdout);
    assert.deepEqual(
      issues.map((i) => [i.at.file, i.guideline]),
      [[detail, "Use the approved endpoint."]],
    );
    assert.deepEqual(
      warnings.map((i) => [i.at.file, i.guideline]),
      [[view, "Use a loader."]],
    );
    const lookup = (file) =>
      JSON.parse(success(cli(app.root, ["rules", "eslint/policy/boundary", "--file", file]))).rules;
    const root = lookup(view);
    const nested = lookup(detail);
    assert.equal(root.length, 1);
    assert.equal(nested.length, 1);
    assert.equal(root[0].configFile, "eslint.config.mjs");
    assert.equal(root[0].severity, "warning");
    assert.equal(nested[0].configFile, "src/views/nested/eslint.config.mjs");
    assert.equal(nested[0].severity, "error");
    const discovery = JSON.parse(success(cli(app.root, ["discover", target])));
    assert.deepEqual(
      discovery.rules.toSorted((a, b) => a.configFile.localeCompare(b.configFile)),
      [root[0], nested[0]],
    );
  });

  test("only native mode can activate an indexed rule in an importer via a comment", () => {
    using app = fixture({
      ...files,
      "bretelles.config.ts":
        'import {eslint} from "bretelles/eslint";export default {linters:[eslint()]};',
      "eslint.config.mjs":
        'import guard from "@acme/eslint-plugin-guard";export default [{plugins:{policy:guard},rules:{"policy/no-raw-db":"off"}}];',
      "src/views/cart.js": '/* eslint policy/no-raw-db: "error" */\nimport "../server/db.js";',
    });
    const check = () => cli(app.root, ["check", "src/server/db.js"]);
    const selected = JSON.parse(success(check()));
    assert.deepEqual(selected.issues, []);
    assert.equal(selected.index, null);

    const caller = cli(app.root, ["check", "src/views/cart.js"]);
    assert.equal(caller.status, 1, caller.stderr + caller.stdout);
    assert.deepEqual(
      JSON.parse(caller.stdout).issues.map((i) => i.rule),
      ["bretelles/no-inline-config"],
    );

    writeFileSync(
      join(app.root, "bretelles.config.ts"),
      'import {eslint} from "bretelles/eslint";export default {strict:false,linters:[eslint()]};',
    );
    const result = check();
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.deepEqual(
      JSON.parse(result.stdout).issues.map((i) => [i.rule, i.at.file]),
      [["policy/no-raw-db", "src/views/cart.js"]],
    );
  });

  test("rule lookup respects inherited Oxlint overrides without indexing unrelated sources", () => {
    const rulesConfig = {
      jsPlugins: ["@acme/eslint-plugin-guard"],
      categories: { correctness: "off" },
      rules: { "@acme/guard/no-raw-db": "off" },
      overrides: [
        { files: ["*.js"], rules: { "@acme/guard/no-raw-db": "warn" } },
        { files: ["./src/views/**"], rules: { "@acme/guard/no-raw-db": "error" } },
        { files: ["**/unusual.@(js|ts)"], rules: { "@acme/guard/no-retry": "error" } },
      ],
    };
    using app = fixture({
      ...files,
      "src/broken.ts": "const = ;",
      ".oxlintrc.jsonc": '{// base\n"extends":["./base.json"],}',
      "base.json": JSON.stringify(rulesConfig),
      "bretelles.config.ts":
        'import {oxlint} from "bretelles/oxlint";export default {linters:[oxlint()]};',
    });
    function lookup(file, id = "no-raw-db") {
      const out = cli(app.root, ["rules", `oxlint/@acme/guard/${id}`, "--file", file]);
      return JSON.parse(success(out)).rules[0];
    }
    assert.equal(lookup("src/views/cart.js").severity, "error");
    assert.equal(lookup("src/loaders/cart.js").severity, "warning");
    assert.equal(lookup("src/broken.ts").status, "disabled");
    assert.equal(lookup("src/views/cart.js", "no-retry").status, "unknown");

    for (const invalid of ["../outside.js", "src", "missing.ts"])
      assert.equal(cli(app.root, ["rules", "--file", invalid]).status, 2);
  });

  test("an unlocated Oxlint plugin failure keeps its native message and exits as incomplete", () => {
    using app = fixture({
      "bretelles.config.ts":
        'import {oxlint} from "bretelles/oxlint";export default {linters:[oxlint()]};',
      ".oxlintrc.json": JSON.stringify({
        jsPlugins: ["./broken.mjs"],
        rules: { "guard/custom": "error" },
      }),
      "broken.mjs": `import {definePlugin,defineRules} from "bretelles/plugin";
      export default definePlugin({name:"guard",rules:defineRules({
        custom: {guideline:"Check the policy.",rule:(_,input)=>({Program(){return input.project.files.size;}})}
      })});`,
      "src/app.ts": "export {};",
    });
    const check = cli(app.root, ["check", "src/app.ts"]);
    assert.equal(check.status, 2, check.stderr + check.stdout);
    assert.match(check.stderr, /Provide sources or a project loader/);
    assert.match(check.stderr, /src\/app.ts/);
    assert.doesNotMatch(check.stderr, /ZodError|too_small/);
  });

  test("each enabled registration chooses its own first matching import, including aliases of one plugin", () => {
    for (const second of ["make('other')", "one"]) {
      using app = fixture({
        ...files,
        "bretelles.config.ts": eslintConfig,
        "eslint.config.mjs": `
        import {definePlugin, defineRules, firstMatchingImport, noImports} from "bretelles/plugin";
        const prevent = () => noImports({from:"src/views/**",to:"src/server/**"});
        const group = firstMatchingImport([defineRules({
          first:{guideline:"First.",rule:prevent()},
          fallback:{guideline:"Fallback.",rule:prevent()}
        })]);
        const make = name => definePlugin({name,sources:{},rules:group});
        const one = make("one");
        export default [{plugins:{one, two:${second}},rules:{"one/first":"warn","one/fallback":"error","two/fallback":"error"}}];
      `,
      });
      const check = cli(app.root, ["check", "src/server/db.js"]);
      assert.equal(check.status, 1, check.stderr + check.stdout);
      const { issues, warnings } = JSON.parse(check.stdout);
      assert.deepEqual(
        issues.map((d) => d.rule),
        ["two/fallback"],
      );
      assert.deepEqual(
        warnings.map((d) => d.rule),
        ["one/first"],
      );
    }
  });

  test("disjoint flat config groups select the registered plugin per reporter, even under the same ID", () => {
    using app = fixture({
      ...files,
      "bretelles.config.ts": eslintConfig,
      "eslint.config.mjs": `
      import {definePlugin,defineRules,noImports} from "bretelles/plugin";
      function section({folder, guideline, severity}) {
        const policy = definePlugin({name:"guard",sources:{},rules:defineRules({
          access:{guideline,rule:noImports({from:"src/**",to:"src/server/**"})}
        })});
        return {files:["src/"+folder+"/*.js"],plugins:{policy},rules:{"policy/access":severity}};
      }
      export default [
        section({folder:"views",guideline:"Move to a loader.",severity:"warn"}),
        section({folder:"loaders",guideline:"Use the service.",severity:"error"}),
      ];`,
    });
    const result = cli(app.root, ["check", "src/server/db.js"]);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    const { issues, warnings } = JSON.parse(result.stdout);
    assert.deepEqual(
      issues.map((d) => [d.at.file, d.guideline]),
      [["src/loaders/cart.js", "Use the service."]],
    );
    assert.deepEqual(
      warnings.map((d) => [d.at.file, d.guideline]),
      [["src/views/cart.js", "Move to a loader."]],
    );
    const lookup = (file) =>
      JSON.parse(success(cli(app.root, ["rules", "eslint/policy/access", "--file", file]))).rules;
    const view = lookup("src/views/cart.js");
    const loader = lookup("src/loaders/cart.js");
    assert.equal(view.length, 1);
    assert.equal(view[0].severity, "warning");
    assert.equal(loader.length, 1);
    assert.equal(loader[0].severity, "error");
    const discovery = JSON.parse(success(cli(app.root, ["discover", "src/server/db.js"])));
    assert.deepEqual(
      discovery.rules.toSorted((a, b) => a.guideline.localeCompare(b.guideline)),
      [...view, ...loader],
    );
  });

  test("a native warning without guidance cannot inherit a different plugin's review exception", () => {
    const ordinary = `const ordinary={rules:{"no-raw-db":{create(context){return {Program(node){context.report({node,message:"External warning."})}}}}}};`;
    const nativeSection = `{files:["**/*.js"],plugins:{policy:ordinary},rules:{"policy/no-raw-db":"warn"}}`;
    const guidedSection = `{files:["src/views/**"],plugins:{policy:guard},rules:{"policy/no-raw-db":"warn"}}`;

    for (const nested of [false, true]) {
      using app = fixture({
        ...files,
        "bretelles.config.ts": `import {eslint} from "bretelles/eslint";export default {strict:false,linters:[eslint({}, {denyWarnings:true,reviewWarnings:["policy/no-raw-db"]})]};`,
        "eslint.config.mjs": `import guard from "@acme/eslint-plugin-guard";
        ${ordinary} export default [${guidedSection},${nested ? "" : nativeSection.replace("**/*.js", "src/server/**")}];`,
        ...(nested && {
          "src/server/eslint.config.mjs": `${ordinary}export default [${nativeSection}];`,
        }),
      });

      for (const mode of ["check", "discover"]) {
        const result = cli(app.root, [mode, "src/server/db.js"]);
        assert.equal(result.status, mode === "check" ? 1 : 0, result.stderr + result.stdout);
        const data = JSON.parse(result.stdout);
        assert.equal(data.linters[0].failed, true);
        assert.deepEqual(
          data.reviews.map((d) => d.at.file),
          ["src/views/cart.js"],
        );
        assert.deepEqual(
          data.warnings.map((d) => [d.at.file, d.message, d.guideline]),
          [["src/server/db.js", "External warning.", undefined]],
        );
      }
    }
  });

  test("discover status is independent of whether the native host visits unrelated reporters", () => {
    for (const related of ["", "relatedFiles:()=>[],"]) {
      using app = fixture({
        ...files,
        "bretelles.config.ts": eslintConfig,
        "eslint.config.mjs": `
        import {definePlugin,defineRules,onProject} from "bretelles/plugin";
        const policy=definePlugin({name:"guard",sources:{},rules:defineRules({
          extra:{guideline:"Do more.",${related}rule:onProject(()=>[])},
          all:{guideline:"Check the whole project.",${related}rule:onProject(()=>[])},
        })});
        export default [{plugins:{policy},rules:{"policy/all":"error"}},
          {files:["src/views/**"],rules:{"policy/extra":"error"}}];`,
      });
      const { rules: catalog } = JSON.parse(
        success(cli(app.root, ["discover", "src/server/db.js"])),
      );
      assert.equal(catalog.find((d) => d.name === "eslint/policy/extra").status, "disabled");
    }
  });

  test("ESLint sees hidden packages and skips ignored nested configs when expanding reporters", () => {
    const page = ".views/cart.js";
    const target = "src/server/db.js";
    using app = fixture({
      "bretelles.config.ts": eslintConfig,
      "eslint.config.mjs": 'export default [{ignores:["ignored/**"]}];',
      ".views/eslint.config.mjs": `
      import {definePlugin, defineRules, noImports} from "bretelles/plugin";
      const policy=definePlugin({name:"guard",sources:{include:[".views/**","src/**","ignored/**"]},rules:defineRules({
        access:{guideline:"Use the loader.",rule:noImports({from:".views/**",to:"src/server/**"})}
      })});
      export default [{plugins:{policy},rules:{"policy/access":"error"}}];`,
      "ignored/eslint.config.mjs": 'throw new Error("unexpected config");',
      "ignored/cart.js": 'import "../src/server/db.js";',
      [page]: 'import "../src/server/db.js";',
      [target]: "export {};",
    });
    const result = cli(app.root, ["check", target]);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.deepEqual(
      JSON.parse(result.stdout).issues.map((i) => [i.at.file, i.guideline]),
      [[page, "Use the loader."]],
    );
    const catalog = JSON.parse(success(cli(app.root, ["rules", "--file", page])));
    assert.deepEqual(
      catalog.rules.map((r) => [r.status, r.configFile]),
      [["enabled", ".views/eslint.config.mjs"]],
    );
  });

  test(
    "Bun loads the packed team's plugin, honors disabled rules and follows incoming violations",
    bunTests(),
    () => {
      for (const flavor of ["oxlint", "eslint"]) {
        const config = (severity) =>
          flavor === "eslint"
            ? {
                "eslint.config.mjs": `import policy from "@acme/eslint-plugin-guard";
          export default [{plugins:{policy}, linterOptions:{noInlineConfig:true},rules:{"policy/no-raw-db":"${severity}"}}];`,
              }
            : {
                ".oxlintrc.json": JSON.stringify({
                  categories: { correctness: "off" },
                  jsPlugins: [{ name: "policy", specifier: "@acme/eslint-plugin-guard" }],
                  rules: { "policy/no-raw-db": severity },
                }),
              };
        const contents = {
          ...files,
          "bretelles.config.ts": `import {bun} from "bretelles/bun";export default {strict:false,linters:[bun({}, {flavor:"${flavor}"})]};`,
        };
        using app = fixture({ ...contents, ...config("error") });

        for (const scope of [[], ["src/views/cart.js"], ["src/server/db.js"]]) {
          const result = cli(app.root, ["check", ...scope]);
          assert.equal(result.status, 1, result.stderr + result.stdout);
          assert.deepEqual(
            JSON.parse(result.stdout).issues.map((i) => [i.rule, i.at.file, i.guideline]),
            [["policy/no-raw-db", "src/views/cart.js", "Read through a loader."]],
          );
        }

        using off = fixture({ ...contents, ...config("off") });
        const result = JSON.parse(success(cli(off.root, ["check", "src/views/cart.js"])));
        assert.equal(result.index, null);
        assert.deepEqual(result.issues, []);
      }
    },
  );

  test(
    "Bun refuses an ambiguous review ID while allowing explicit advice and distinct rules",
    bunTests(),
    () => {
      const flags = { flavor: "eslint", denyWarnings: true, reviewWarnings: ["policy/no-raw-db"] };
      function config({ rule = "no-raw-db", guidelines = {} } = {}) {
        return {
          ...files,
          "bretelles.config.ts": `import {bun} from "bretelles/bun";export default {strict:false,linters:[bun(${JSON.stringify(guidelines)},${JSON.stringify(flags)})]};`,
          "eslint.config.mjs": `
        import guard from "@acme/eslint-plugin-guard";
        const external={rules:{"${rule}":{create(context){return { Program(node){context.report({node,message:"External warning."});} };}}}};
        export default [
          {files:["src/views/**"],plugins:{policy:guard},rules:{"policy/no-raw-db":"warn"}},
          {files:["src/server/**"],plugins:{policy:external},rules:{"policy/${rule}":"warn"}},
        ];`,
        };
      }
      const server = "src/server/db.js";
      using ambiguous = fixture(config());
      assert.ok(JSON.parse(success(cli(ambiguous.root, ["rules"]))).rules.length);

      for (const args of [
        ["check", server],
        ["discover", server],
        ["rules", "--file", server],
      ]) {
        const out = cli(ambiguous.root, args);
        assert.equal(out.status, 2, out.stderr + out.stdout);
        assert.match(out.stderr, /Conflicting Bun plugin guidelines for "policy\/no-raw-db"/);
      }

      using annotated = fixture(
        config({ guidelines: { "policy/no-raw-db": { guideline: "Shared exception." } } }),
      );
      const data = JSON.parse(success(cli(annotated.root, ["check", server])));
      assert.deepEqual(
        data.reviews.map((d) => d.guideline),
        ["Shared exception.", "Shared exception."],
      );
      using distinct = fixture(config({ rule: "other" }));
      const result = cli(distinct.root, ["check", server]);
      assert.equal(result.status, 1, result.stderr + result.stdout);
      assert.deepEqual(
        JSON.parse(result.stdout).warnings.map((d) => d.rule),
        ["policy/other"],
      );
    },
  );

  test("ESLint routing keeps ignored child configs closed and lets a nearer parent replace root ignores", () => {
    using closed = fixture({
      "bretelles.config.ts":
        'import {eslint} from "bretelles/eslint";export default {linters:[eslint({}, {files:["**/*.js"]})]};',
      "eslint.config.mjs": 'export default [{ignores:["src/ignored/**"]}];',
      "src/app.js": "export {};",
      "src/ignored/user.js": "export {};",
      "src/ignored/eslint.config.mjs": 'throw Error("unexpected unrelated config");',
    });
    const result = JSON.parse(success(cli(closed.root, ["check", "src"])));
    assert.equal(result.linters[0].checked, 1);

    using active = fixture({
      ...files,
      "bretelles.config.ts": eslintConfig,
      "eslint.config.mjs": 'export default [{ignores:["src/views/**"]}];',
      "src/eslint.config.mjs": "export default [{}];",
      "src/views/eslint.config.mjs": boundaryConfig("Use the loader.", "error"),
    });
    const focused = cli(active.root, ["check", "src/server/db.js"]);
    assert.equal(focused.status, 1, focused.stderr + focused.stdout);
    assert.deepEqual(
      JSON.parse(focused.stdout).issues.map((i) => [i.rule, i.at.file]),
      [["policy/boundary", "src/views/cart.js"]],
    );
  });

  for (const adapter of ["eslint", "bun"]) {
    test(
      `${adapter} follows incoming reports inside an explicitly requested package, preserving the original scope`,
      adapter === "bun" ? bunTests() : {},
      () => {
        for (const bounded of [true, false]) {
          const options = {
            ...(adapter === "bun" && { flavor: "eslint" }),
            ...(bounded && { files: ["**/*.js"] }),
          };
          const folder = "screens";
          const target = "screens/server/db.js";
          using app = fixture({
            "bretelles.config.ts": `import {${adapter}} from "bretelles/${adapter}";export default {strict:false,linters:[${adapter}({},${JSON.stringify(options)})]};`,
            "eslint.config.mjs": 'export default [{ignores:["screens/**"]}];',
            "app.js": "export {};",
            "screens/eslint.config.mjs": `
          import {definePlugin, defineRules, noImports, onProject} from "bretelles/plugin";
          const policy=definePlugin({name:"guard",sources:{},rules:defineRules({
            access:{guideline:"Use the loader.",rule:noImports({from:"screens/**",to:"screens/server/**"})},
            all:{guideline:"Inspect the project.",rule:onProject(()=>[])},
          })});
          export default [{plugins:{policy},rules:{"policy/access":"error","policy/all":"${bounded ? "off" : "error"}","no-debugger":"error"},linterOptions:{noInlineConfig:true}}];
        `,
            "screens/entry.js": 'import "./server/db.js";',
            "screens/unrelated.js": "debugger;",
            [target]: "export {};",
          });
          const result = cli(app.root, ["check", target]);
          assert.equal(result.status, 1, result.stderr + result.stdout);
          assert.deepEqual(
            JSON.parse(result.stdout).issues.map((i) => [i.rule, i.at.file]),
            [["policy/access", `${folder}/entry.js`]],
          );
        }
      },
    );
  }
}
