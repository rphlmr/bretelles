import assert from "node:assert/strict";
import { checkJson, config, success } from "./consumer.mjs";

export const plugin = `
  import { definePlugin, defineRule, onImport, crossesBoundary } from "bretelles/plugin";
  const boundary = defineRule({
    name: "boundary",
    guideline: "Use the shared package.",
    create: onImport(({from, to}) => {
      if (to.includes("node_modules/")) throw new Error("Unexpected external package.");
      return crossesBoundary({from,to},["ui/**","storage/**"]) ? "Private storage import." : undefined;
    }),
  });
  export default definePlugin({ name: "shop", rules: [boundary] });
`;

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
      },
    ],
  );
  const broken = checkJson(app, { files: [file], status: 1 });
  assert.equal(broken.checked, 0);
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
      create: onProject(({ project }) => findReferenceIssues(project, pages)),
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
    { name: id, linter: adapter, guideline: "Register each page once." },
  ]);
  const broken = checkJson(app, { files: [registry], status: 1 });
  assert.equal(broken.checked, 1);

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
  write("layers/extra.js", "export {};");
  write(
    "layers/plugin.mjs",
    `
    import {definePlugin, defineRules, noImports} from "bretelles/plugin";
    export default definePlugin({
      name:"cart", sources:{include:["layers/**"]},
      rules: defineRules({
        database:{guideline:"Load data in a route.",create:noImports({from:"layers/views/**",to:"layers/db.js"})},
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
  const broken = checkJson(app, { files: [target], status: 1 });
  assert.equal(broken.linters[0].checked, 2);
  assert.deepEqual(
    broken.issues.map(({ rule, at, guideline }) => [rule, at.file, guideline]),
    [["cart/database", caller, "Load data in a route."]],
  );

  if (adapter === "oxlint") {
    configure({ disableNestedConfig: true });
    assert.equal(checkJson(app, { files: [target] }).checked, 0);
    configure(flags);
  }

  if (ox) write(".gitignore", "node_modules/\nlayers/views/\n");
  else write("eslint.config.mjs", 'export default [{ignores:["layers/views/**"]}];');

  const ignored = checkJson(app, { files: [target] });
  assert.equal(ignored.checked, 0);
  assert.deepEqual(ignored.issues, []);
  write(".gitignore", "node_modules/\n");
}
