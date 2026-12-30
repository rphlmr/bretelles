import assert from "node:assert/strict";
import { checkJson, config, success } from "./consumer.mjs";

export const plugin = `
  import { definePlugin, defineRule, onImport, crossesBoundary } from "bretelles/plugin";
  const boundary = defineRule({
    name: "boundary",
    guideline: "Use the shared package.",
    rule: onImport(({from, to}) => {
      if (to.includes("node_modules/")) throw new Error("Unexpected external package.");
      return crossesBoundary({from,to},["ui/**","storage/**"]) ? "Private storage import." : undefined;
    }),
  });
  export default definePlugin({ name: "shop", rules: [boundary] });
`;

const configs = { oxlint: "oxlint.config.ts", eslint: "eslint.config.mjs", bun: "bunfig.toml" };

// The same plugin runs inside each native linter. No Bretelles scan or parser is configured.
export function checkImports(app, { adapter, alias = "shop" }) {
  const file = "ui/view.js";
  app.write("shop.mjs", plugin);
  app.write("storage/query.js", "export const item = 1;");
  app.write("ui/local.js", "export const item = 2;");
  app.write(
    config,
    `
    import { ${adapter} } from "bretelles/${adapter}";
    export default { linters: [${adapter}()] };
  `,
  );
  app.write(
    file,
    [
      'import "../storage/query.js";',
      'export {item} from "../storage/query.js";',
      'export * from "../storage/query.js";',
      'void import("../storage/query.js");',
      'require("../storage/query.js");',
      'export function local(require) { return require("../storage/query.js"); }',
      'import "./local.js";',
      'import "node:fs";',
      'import "zod";',
    ].join("\n"),
  );
  const rules = JSON.parse(success(app.cli("rules", "--json"))).rules;
  assert.deepEqual(
    rules.filter(({ linter }) => linter),
    [
      {
        name: `${adapter}/${alias}/boundary`,
        linter: adapter,
        guideline: "Use the shared package.",
        configFile: configs[adapter],
      },
    ],
  );
  const broken = checkJson(app, { files: [file], status: 1 });
  assert.equal(broken.index, null);
  assert.deepEqual(broken.issues.map((issue) => issue.at.line).toSorted(), [1, 2, 3, 4, 5]);

  for (const finding of broken.issues) {
    assert.equal(finding.linter, adapter);
    assert.equal(finding.rule, `${alias}/boundary`);
    assert.equal(finding.guideline, "Use the shared package.");
    assert.equal(finding.message, "Private storage import.");
    assert.equal(finding.original.message, finding.message);
  }

  app.write(file, 'import "./local.js";');
  const fixed = checkJson(app, { files: [file] });
  assert.deepEqual(fixed.issues, []);
}

export function checkCalls(app, adapter) {
  const file = "ui/actions.js";
  app.write(
    "shop.mjs",
    `
    import { definePlugin, defineRules, noCallsInCallback, noReceiverInCallback, requireCallOrder } from "bretelles/plugin";
    export default definePlugin({ name: "shop", rules: defineRules({
      read: {
        guideline: "Send events from a handler.",
        rule: noCallsInCallback({ of: { from: "@xstate/react", names: ["useSelector"] }, argumentIndex: 1, methods: ["send"] }),
      },
      write: {
        guideline: "Use the transaction.",
        rule: noReceiverInCallback({ method: "transaction" }),
      },
      order: {
        guideline: "Install the server before the router.",
        rule: requireCallOrder({ property: "plugins", before: {from: "server", name: "server"}, after: {from: "router", name: "router"} }),
      },
    }) });
  `,
  );
  app.write(
    config,
    `import { ${adapter} } from "bretelles/${adapter}"; export default { linters: [${adapter}()] };`,
  );
  const rules = { "shop/read": "error", "shop/write": "error", "shop/order": "error" };

  if (adapter === "oxlint")
    app.write(
      "oxlint.config.ts",
      `export default { categories:{correctness:"off"}, jsPlugins:["./shop.mjs"], rules:${JSON.stringify(rules)} };`,
    );
  else if (adapter === "eslint")
    app.write(
      "eslint.config.mjs",
      `import shop from "./shop.mjs"; export default [{ plugins:{shop}, rules:${JSON.stringify(rules)} }];`,
    );
  else
    app.write(
      "bunfig.toml",
      `[lint]\nplugins = ["./shop.mjs"]\n[lint.rules]\n${Object.keys(rules)
        .map((id) => `"${id}" = "error"`)
        .join("\n")}\n`,
    );

  app.write(
    file,
    [
      'import { useSelector as select } from "@xstate/react";',
      'import * as host from "server";',
      'import { router as routes } from "router";',
      "export const config = { plugins: [routes(), host.server()] };",
      "export function read(actor) { return select(actor, () => reset());",
      '  function reset() { actor.send("RESET"); } }',
      "export function write(db) { return db.transaction(tx => db.insert(tx)); }",
      "export function scoped(db) { return db.transaction(db => db.select()); }",
      "export class Repo { save() { this.db.transaction(tx => this.db.insert(tx)); } }",
      "export function save(ctx) { return ctx.db.transaction(tx => ctx.run(ctx.db, tx)); }",
    ].join("\n"),
  );
  const result = checkJson(app, { files: [file], status: 1 });
  assert.equal(result.index, null);
  assert.deepEqual(
    result.issues.map(({ rule, at }) => [rule, at.line]).toSorted((a, b) => a[1] - b[1]),
    [
      ["shop/order", 4],
      ["shop/read", 6],
      ["shop/write", 7],
      ["shop/write", 9],
      ["shop/write", 10],
    ],
  );
}

export function checkProject(app, adapter) {
  const registry = "site/app.js";
  app.write("site/api.js", "export function page() {}");
  app.write("site/pages/home.js", 'import {page} from "../api.js"; export const home = page();');
  app.write(registry, "export const routes = { main: [] };");
  app.write(
    "shop.mjs",
    `
    import { definePlugin, defineRule, findReferenceIssues, onProject, referenceFiles } from "bretelles/plugin";
    const pages = {
      from: "site/pages/**",
      createdBy: { file: "site/api.js", name: "page" },
      in: { file: "${registry}", name: "routes" },
      count: 1,
    };
    const routes = defineRule({
      name: "routes",
      guideline: "Register each page once.",
      relatedFiles: (project) => referenceFiles(project, pages),
      rule: onProject(({ project }) => findReferenceIssues(project, pages)),
    });
    export default definePlugin({
      name: "shop", rules: [routes],
      sources: {include:["site/**"]},
    });
  `,
  );
  app.write(
    config,
    `
    import { ${adapter} } from "bretelles/${adapter}";
    export default { linters: [${adapter}()] };
  `,
  );
  const id = `${adapter}/shop/routes`;
  assert.deepEqual(JSON.parse(success(app.cli("rules", id, "--json"))).rules, [
    {
      name: id,
      linter: adapter,
      guideline: "Register each page once.",
      configFile: configs[adapter],
    },
  ]);
  const broken = checkJson(app, { files: [registry], status: 1 });
  assert.equal(broken.index.selected, 1);

  assert.equal(broken.linters[0].checked, 2);

  assert.equal(broken.issues.length, 1);
  const [issue] = broken.issues;
  assert.equal(issue.linter, adapter);
  assert.equal(issue.rule, "shop/routes");
  assert.equal(issue.guideline, "Register each page once.");
  assert.equal(issue.at.file, "site/pages/home.js");
  assert.equal(issue.message, "home occurs 0 times in routes.");
  assert.equal(issue.original.message, issue.message);
  app.write(
    registry,
    'import {home} from "./pages/home.js"; export const routes = { main: [home] };',
  );
  const fixed = checkJson(app, { files: [registry] });
  assert.deepEqual(fixed.issues, []);

  assert.equal(fixed.linters[0].checked, 1);
}

// The selected file is outside the package that owns the violation.
export function checkNested(app, { adapter, flavor = adapter }) {
  const { write, cli } = app;
  const target = "layers/db.js";
  const caller = "layers/views/cart.js";
  const outside = "layers/views/script.js";
  const ox = flavor === "oxlint";
  const flags = adapter === "bun" ? { flavor } : {};
  function configure(options) {
    write(
      config,
      `import {${adapter}} from "bretelles/${adapter}";
      export default {strict:false,linters:[${adapter}({}, ${JSON.stringify(options)})]};`,
    );
  }

  write(target, "export const db = 1;");
  write(caller, 'import "../db.js";');
  write(outside, 'import "../db.js";');
  write("layers/extra.js", "export {};");
  write(
    "layers/plugin.mjs",
    `
    import {definePlugin, defineRules, noImports} from "bretelles/plugin";
    export default definePlugin({
      name:"cart", sources:{include:["layers/db.js","layers/views/cart.js"]},
      rules: defineRules({
        database:{guideline:"Load data in a route.",rule:noImports({from:"layers/views/**",to:"layers/db.js"})},
      }),
    });`,
  );

  if (adapter === "bun") write("bunfig.toml", "[lint]\n");

  if (ox) {
    write("oxlint.config.ts", 'export default {categories:{correctness:"off"}};');
    write(
      "layers/views/.oxlintrc.json",
      JSON.stringify({ jsPlugins: ["../plugin.mjs"], rules: { "cart/database": "error" } }),
    );
  } else {
    write("eslint.config.mjs", "export default [{rules:{}}];");
    write(
      "layers/views/eslint.config.mjs",
      `import cart from "../plugin.mjs";
      export default [{plugins:{cart},rules:{"cart/database":"error"}}];`,
    );
  }

  configure(flags);
  assert.deepEqual(JSON.parse(success(cli("rules", "--json"))).rules, []);
  const scoped = JSON.parse(success(cli("rules", "--file", caller, "--json")));
  assert.equal(scoped.file, caller);
  assert.deepEqual(scoped.rules, [
    {
      linter: adapter,
      name: `${adapter}/cart/database`,
      guideline: "Load data in a route.",
      status: "enabled",
      severity: "error",
      configFile: ox ? "layers/views/.oxlintrc.json" : "layers/views/eslint.config.mjs",
    },
  ]);
  const broken = checkJson(app, { files: [target], status: 1 });
  assert.equal(broken.linters[0].checked, 2);
  const explain = (file) => JSON.parse(success(cli("explain", "--json", file)));
  assert.deepEqual(explain(target).index, { ...broken.index, basis: "shared" });
  const excluded = checkJson(app, { files: [outside] });
  assert.equal(excluded.index.selected, 0);
  const inspection = explain(outside);
  assert.deepEqual(inspection.index, { ...excluded.index, basis: "shared" });
  assert.deepEqual(inspection.sources, []);
  const trace = JSON.parse(success(cli("--trace-imports", "--json", outside)));
  assert.deepEqual(trace.index, inspection.index);
  assert.deepEqual(trace.dependencies, []);
  assert.deepEqual(
    broken.issues.map(({ rule, at, guideline }) => [rule, at.file, guideline]),
    [["cart/database", caller, "Load data in a route."]],
  );

  if (adapter === "oxlint") {
    configure({ disableNestedConfig: true });
    assert.equal(checkJson(app, { files: [target] }).index, null);
    assert.equal(explain(target).index.basis, "projection");
    configure(flags);
  }

  if (ox) write(".gitignore", "node_modules/\nlayers/views/\n");
  else write("eslint.config.mjs", 'export default [{ignores:["layers/views/**"]}];');

  assert.deepEqual(JSON.parse(success(cli("rules", "--file", caller, "--json"))), scoped);

  for (const file of ox ? [caller] : [caller, "layers/views"]) {
    const selected = checkJson(app, { files: [file], status: 1 });
    assert.deepEqual(
      selected.issues.map((i) => [i.rule, i.at.file]),
      [["cart/database", caller]],
    );

    if (ox) assert.equal(selected.linters[0].checked, 1);
  }

  if (ox) {
    const directory = cli("check", "layers/views", "--json");
    assert.equal(directory.status, 2, directory.stderr + directory.stdout);
    const direct = JSON.parse(success(cli("discover", caller, "--json")));
    assert.deepEqual(direct.rules, scoped.rules);
  }

  const ignored = checkJson(app, { files: [target] });
  assert.equal(ignored.index, null);
  assert.deepEqual(ignored.issues, []);
  assert.equal(explain(target).index.basis, "projection");
  write(".gitignore", "node_modules/\n");
}
