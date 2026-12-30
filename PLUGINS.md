# Write a native linter plugin

Use `defineRules` to give each check a short name. Put the check in `rule` and the
instructions for fixing a violation in `guideline`. Use `definePlugin` once to group
the rules under a shared name. The linter activates each rule and sets its severity.

For a check your linter already provides, [add a guideline in the linter config](./LINTERS.md#annotate-an-existing-config).

```ts
// lint/shop.ts
import { crossesBoundary, definePlugin, defineRules, onImport } from "bretelles/plugin";

const boundaries = defineRules({
  boundary: {
    guideline: "Move shared types to contracts/ and call the public API.",
    rule: onImport((site) =>
      crossesBoundary(site, ["ui/**", "storage/**"])
        ? `${site.from} imports ${site.to}.`
        : undefined,
    ),
  },
});

export default definePlugin({ name: "shop", rules: boundaries });
```

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { oxlint } from "bretelles/oxlint";

export default defineConfig({
  jsPlugins: ["./lint/shop.ts"],
  rules: { "shop/boundary": "error" },
});

export const bretelles = defineBretelles({ linters: [oxlint()] });
```

Run `bretelles rules oxlint/shop/boundary` before editing. Run `bretelles check` to see the
native diagnostic and its guideline. With this config, importing the plugin and listing
guidelines require no project scan. ESLint flat config accepts the same plugin under
`plugins: { shop }`. Bun can load it from `[lint].plugins` in `bunfig.toml`.

Return a message from `onImport` to flag the import. Return `undefined` to allow it.
The helper points the linter at the exact specifier.

`onImport` visits literal imports, type imports, re-exports, dynamic imports and unshadowed
`require` calls. The default resolver uses Node's `createRequire` and skips external packages.
Use `resolve: ({ root, from, specifier, kind, phase }) => ...` for a custom resolver.
For TypeScript paths or cross-file rules, add `sources: {}` to `definePlugin`.
The same plugin factory works with ESLint, Oxlint and Bun.

`onImport` visits each distinct resolved target of a declaration once. Its `phase`
describes the declaration. `import type { DB }` is `"type"`. `import { type DB }` can
still load the module for side effects, so its phase is `"runtime"`. If a mixed import
resolves types and values to different files, the type target gets a separate visit.
Use [a member check](#check-type-imports) for individual bindings.

Two type imports from the same package can select different exports with
`with { "resolution-mode": "require" }` and `with { "resolution-mode": "import" }`.
`onImport` and a custom resolver receive the explicit `resolutionMode` when present.
`specifierAt` points to the opening quote when the parser supplies a location.
Lines and UTF-16 columns start at one. With an index, `onImport` matches that occurrence.
If you call `resolveImport(project, request)` yourself, pass `kind`, `phase` and
`specifierAt` when needed. Ambiguous queries throw. Use `getImports` for all matches.

## Check callbacks and call order

These checks use the linter's syntax tree and scope information for the current file.
They work without `sources` or a dependency on the libraries being checked.

```ts
// lint/shop.ts
import {
  definePlugin, defineRules, noCallsInCallback, noReceiverInCallback, requireCallOrder,
} from "bretelles/plugin";

const rules = defineRules({
  "explicit-retry": {
    guideline: "Let the workflow decide when to retry. Keep manual retries in event handlers.",
    rule: noCallsInCallback({
      of: { from: "react", names: ["useEffect", "useLayoutEffect"] },
      methods: ["retry"],
    }),
  },
  "read-only-selector": {
    guideline: "Read the XState snapshot here. Send events from a handler.",
    rule: noCallsInCallback({
      of: { from: "@xstate/react", names: ["useSelector"] },
      argumentIndex: 1,
      methods: ["send"],
    }),
  },
  "transaction-handle": {
    guideline: "Pass the Drizzle transaction to every query and repository in this callback.",
    rule: noReceiverInCallback({ method: "transaction" }),
  },
  "server-before-router": {
    guideline: "Install the Hono server before React Router in Vite.",
    rule: requireCallOrder({
      property: "plugins",
      before: { from: "react-router-hono-server/dev", name: "reactRouterHonoServer" },
      after: { from: "@react-router/dev/vite", name: "reactRouter" },
    }),
  },
});

export default definePlugin({ name: "shop", rules });
```

Use native overrides to enable each check where its guideline applies, for example
`shop/transaction-handle` in your Drizzle repositories and `shop/server-before-router`
in `**/vite.config.ts`. Start with a [review warning](./LINTERS.md#keep-reviews-separate-from-violations)
when the same method name has other meanings.

- `noCallsInCallback` flags `useEffect(() => op.retry(), [])` and `useEffect(op.retry, [])`.
  It follows direct calls to local functions and `const` functions, including the
  implementation of an overloaded TypeScript function. A function passed to an event
  listener stays separate. Methods match by static name on any object. Use
  `argumentIndex: 1` for the second argument. Both callback helpers default to index zero.
- `noReceiverInCallback` flags `db.transaction(tx => db.insert(table))` and allows
  `db.transaction(tx => tx.insert(table))`. It checks references to the original binding in
  an inline callback, including nested closures. It also recognizes one static property
  such as `ctx.db`, including `const { db: handle } = ctx`, and follows `this.db` through arrows.
  It does not infer database types or follow aliases of the receiver.
- `requireCallOrder` compares direct calls in the same literal array when both are present.
  Omit `from` for a local function such as `{ name: "serveEmbedBuild" }`. Spreads and
  dynamically assembled arrays are opaque.

Use the module specifier and original export name for imports. Local aliases and namespace
members work. Property names can use dots, string literals or template literals
without substitutions. You can [share these checks as a preset](#share-an-architecture-preset).

## Check parameter limits

Use `maxParameters` when some signatures need a caller's contract checked before a refactor.
It returns two rules with one shared limit. The project decides which signatures may be external.

```ts
// lint/app.ts
import { definePlugin, defineRules, maxParameters } from "bretelles/plugin";

const parameters = maxParameters({
  max: 2,
  isExternal: ({ callback, decorated }) => callback || decorated,
});

export default definePlugin({
  name: "app",
  sources: {},
  rules: defineRules({
    "named-parameters": {
      guideline: "Pass one object with named properties and update callers.",
      rule: parameters.internal,
    },
    "external-signature": {
      guideline: "Check whether the caller requires this positional signature.",
      rule: parameters.external,
    },
  }),
});
```

With this policy, `function save(a, b, c) {}` is internal and an inline callback passed to
`items.map((value, index, list) => ...)` is external. Both exceed the limit. TypeScript's
`this` parameter is excluded. Enable each rule independently in the native config and
[mark external signatures for review](./LINTERS.md#keep-reviews-separate-from-violations).

For broader hints, pass `mayHaveExternalSignature` from `bretelles/signatures` as `isExternal`.
It also recognizes patterns such as `typeof handler`, indexed type annotations and stream hooks.

`decorated` refers to a decorated **parameter**, such as `@Body() input`. A method
decorator such as NestJS's `@Get()` needs a method visitor. This example flags long
GET handler signatures for review. It checks the spelling of a direct decorator call.
Aliases and wrappers need additional binding checks.

```ts
import { defineRule } from "@oxlint/plugins";
import { definePlugin, defineRules } from "bretelles/plugin";

const handler = defineRule({
  meta: { type: "suggestion", schema: [] },
  create({ report }) {
    return {
      MethodDefinition(node) {
        if (node.value.params.length <= 2) return;
        const get = node.decorators.some(({ expression }) =>
          expression.type === "CallExpression" &&
          expression.callee.type === "Identifier" &&
          expression.callee.name === "Get"
        );
        if (get) report({ node: node.key, message: "Long GET handler signature." });
      },
    };
  },
});

export default definePlugin({
  name: "routes",
  rules: defineRules({
    handler: { guideline: "Check the route contract before regrouping parameters.", rule: handler },
  }),
});
```

If controllers follow a separate signature policy, use a native override to avoid
reporting a method twice. This example replaces both generic checks on controller
files and reviews only direct `@Get()` handlers there.

```ts
// Inside the Oxlint config with both plugins registered
overrides: [{
  files: ["**/*.controller.ts"],
  rules: {
    "app/named-parameters": "off",
    "app/external-signature": "off",
    "routes/handler": "warn",
  },
}],
```

## Use a native rule

For an autofix, put the entire linter rule in `rule`. This preserves the metadata that
allows the linter to apply the fix. You can use helpers and complete rules in the same plugin.
If you support multiple linters, keep portable helpers in a shared group. Add rules that
depend on host-specific types or hooks in a separate entry point for that linter.
For example, an `@oxlint/plugins` rule can make its group incompatible with ESLint's
`defineConfig` types.

```ts
// lint/shop.ts
import { defineRule as defineOxlintRule } from "@oxlint/plugins";
import { definePlugin, defineRules } from "bretelles/plugin";

const rename = defineOxlintRule({
  meta: { type: "suggestion", fixable: "code", schema: [] },
  create({ report }) {
    return {
      Literal(node) {
        if (node.value !== "catalogue") return;

        report({
          node,
          message: "Unexpected legacy name.",
          fix: (fixer) => fixer.replaceText(node, '"catalog"'),
        });
      },
    };
  },
});

export default definePlugin({
  name: "shop",
  rules: defineRules({
    rename: { guideline: "Use the catalog name.", rule: rename },
  }),
});
```

Limit the rule to application files. The plugin itself contains the old spelling, so
enabling this autofix everywhere could rewrite the check that detects it.

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { oxlint } from "bretelles/oxlint";

export default defineConfig({
  jsPlugins: ["./lint/shop.ts"],
  overrides: [{ files: ["src/**"], rules: { "shop/rename": "error" } }],
});

export const bretelles = defineBretelles({ linters: [oxlint()] });
```

Run `oxlint --fix src` to apply the fix. The host calls `create` or `createOnce` itself.
The linter receives the original rule object, including its schema, defaults and
suggestions. Bretelles helpers can also use the plugin's project index.

## Share a project index

```ts
// In the first example, keep boundaries and replace the plugin export.
import { findReferenceIssues, onProject, referenceFiles } from "bretelles/plugin";

const pages = {
  from: "pages/**",
  createdBy: { file: "api.ts", name: "definePage" },
  in: { file: "app.ts", name: "routes" },
  count: 1,
};

const registrations = defineRules({
  routes: {
    guideline: "Register each page once in the application router.",
    relatedFiles: (project) => referenceFiles(project, pages),
    rule: onProject(({ project }) => findReferenceIssues(project, pages)),
  },
});

export default definePlugin({
  name: "shop",
  rules: [...boundaries, ...registrations],
  sources: {},
});
```

Enable `"shop/routes": "error"` in the linter config. `onProject` consumes the returned
issues once per session and routes each to its file. Custom queries return an iterable
of `{ at, message }`. Add `guideline` to one result to append a case-specific instruction
after the rule's guideline. The original message stays available in JSON. Use `[]` for a clean result and `[issue]` for one finding.
In a synchronous generator, use `yield issue` or `yield* query`. Both helpers reject
async callbacks.

To customize a diagnostic, keep its location and change only the message. With ES2025
iterator types, `map` and `filter` work directly on both query results.

```ts
const checkRoutes = onProject(({ project }) =>
  findReferenceIssues(project, pages).map((issue) =>
    issue.kind === "count"
      ? { ...issue, message: `${issue.entry.name} has ${issue.references.length} routes.` }
      : issue,
  ),
);
```

Put `sources` on the plugin once. Use `{}` for the default selection or
[configure globs](./PROJECT.md#select-project-sources). The native registration gives
`oxlint()`, `eslint()` or `bun()` both the guidelines and the source selection.
`bretelles rules` reads only the configuration and plugin metadata. When active checks
need project facts, `bretelles check` builds one index in Node and passes it to the
native host, including Bun. Indexed helpers require `sources` or `project` at plugin
definition time. Plain native rules and syntax-only helpers can run without either.

When you run the linter directly, the plugin loads the index on first use and
reuses it per root and plugin instance. For `bun lint`, keep Node.js 26 LTS on `PATH`
for the TypeScript scan. Bun still runs the visitors. A persistent host must call
`shop.reset()` between runs.

For another parser, supply `project: (root) => loadMyProject(root)` in place of
`sources`. Its synchronous return type is `PluginProject`. This loader remains
independent even alongside plugins that share an index.

The temporary snapshot contains module facts and selection metadata. It is removed when
the linter exits, including on failure. Only the native linter runs the plugin rules.

| I need to | Use |
| --- | --- |
| Resolve a specific import or inspect a module | `resolveImport` and `readModule` |
| Inspect direct exported initializers or index an array, record or method chain | `getExports` and `getReferences` |
| Compare the expected reference count of each declaration | `findReferenceIssues` |
| Read dependency edges for files or custom groups | `buildGraph` |
| Check cycles between groups, including type imports and forwarded bindings | `findCycles` with `groupBy`, `includeTypes` and `followReexports` |

### How a targeted check applies overrides

For `bretelles check src/server/db.ts` with a shared index, suppose the import is in
`src/views/cart.ts`. The view's native listener reports the import. Its own `off`, `warn`
or `error` setting applies even when the target has a different override. The report
points to the actual import, and unrelated findings in the view stay out of the result.

For custom `onProject` queries, emit `{ at, related, message }` when either end of a
relationship can trigger the check. Put the actual violation in `at`. Give `related` the
other file's root-relative path or location. For example, a missing registration can
point to the declaration and name the registry as `related`. An unselected issue
needs a selected `related` endpoint. `findReferenceIssues` and `findCycles` supply it
automatically. Native ignores still apply to the reporting file.

Built-in helpers such as `noImports`, `noCycles`,
`referencedOnce` and `exportsUsedOnlyBy` already tell Bretelles which files could
report. For custom visitors, wrappers and `onProject`, use `relatedFiles` on the rule
to do the same **before** the linter starts. Only the linter executes the visitors
and queries. The returned paths never change `project.selected`.

| Where could a finding appear outside the selection? | `relatedFiles` |
| --- | --- |
| Nowhere, for a local visitor or native fix | `[]` |
| A known file | `["src/routes.ts"]` |
| An importer of a selected source | `importers` |
| A producer or registry in `findReferenceIssues` | `(project) => referenceFiles(project, pages)` |
| A witness or relay in `findCycles` | `(project) => cycleFiles(project, grouping)` |
| An export in `findExclusiveConsumers` | `(project) => consumerTargets(project, filter)` |

Use the same options as the query, including the cycle type policy. Return exact
root-relative paths. Extra paths cost work. A missing path can hide a finding.
When the set is unknown, omit `relatedFiles` or return `undefined` for full discovery.
Test a target-only run with a different override on the reporting file. Check the
location and severity against a run with `relatedFiles: () => undefined`.

See [project selection](./PROJECT.md#check-a-path) for costs and scope semantics.

## Share an architecture preset

A preset can be a function in your project or a shared package. This example protects
module entry points and catches import cycles, including cycles between types.

```ts
// lint/modules.ts
import { defineRules, noCycles, publicEntries } from "bretelles/plugin";

export function modules(options: Parameters<typeof publicEntries>[0]) {
  return defineRules({
    "private-module-file": {
      guideline: "Use the module's public entry for values and types. Keep private helpers local.",
      rule: publicEntries(options),
    },
    "no-file-cycles": {
      guideline: "Move shared types or values into an independent module.",
      rule: noCycles({ includeTypes: true }),
    },
  });
}
```

Use the same preset in projects with different folder layouts. Pass a glob to group
sibling folders, or a function that returns a module name for each file. Use `except`
for project-specific entry points.

```ts
// lint/shop.ts
import { definePlugin } from "bretelles/plugin";
import { modules } from "./modules.ts";

export default definePlugin({
  name: "shop",
  sources: {},
  rules: modules({ groupBy: "src/*", entries: "**/*.public.ts" }),
});
```

Activate `shop/private-module-file` and `shop/no-file-cycles` in the native config.
Bretelles reads both instructions from the plugin. If your project already checks file
cycles, keep a single owner for that rule.

## Publish a shared plugin

A platform team can publish an ESM package with a default plugin, reusable rule groups
and a named preset. Keep `bretelles` in `peerDependencies` with the range you test.
Compile the package to JavaScript and emit declarations. Expose both through the
package's `exports` map so consumers get completion without compiling your sources.

```ts
// @acme/eslint-plugin-guard/src/index.ts
import { definePlugin, definePreset, defineRules, noCallsInCallback, noImports } from "bretelles/plugin";

export const shared = defineRules({
  "no-raw-db": {
    guideline: "Read through a loader.",
    rule: noImports({ from: "src/views/**", to: "src/server/**" }),
  },
  "no-retry": {
    guideline: "Let the user trigger retries.",
    rule: noCallsInCallback({ of: { from: "react", names: ["useEffect"] }, methods: ["retry"] }),
  },
});

const guard = definePlugin({ name: "@acme/eslint-plugin-guard", sources: {}, rules: shared });
export default guard;

export const recommended = definePreset(guard, {
  "no-raw-db": "error",
});
```

`definePreset` checks local rule names and severities. Here the package exports two rules,
and the preset enables only `no-raw-db`. Adding a rule to the plugin leaves the preset unchanged.

In the consuming checkout, register the installed package and call the preset.

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { oxlint } from "bretelles/oxlint";
import { recommended } from "@acme/eslint-plugin-guard";

export default defineConfig({
  jsPlugins: ["@acme/eslint-plugin-guard"],
  rules: recommended(),
});
export const bretelles = defineBretelles({
  sources: { include: ["src/**"] },
  linters: [oxlint()],
});
```

`recommended()` returns `{ "@acme/guard/no-raw-db": "error" }`. For a registration
alias, pass that name to the same preset. For example, an ESLint flat config can use
`{ plugins: { policy: guard }, rules: recommended("policy") }`. The rule ID becomes
`policy/no-raw-db`. The plugin's own keys stay local, such as `guard.guidelines["no-raw-db"]`.

Use `"off"`, `"warn"`, `"error"` or their numeric equivalents `0`, `1`, `2`.
For a rule that accepts options, use a tuple such as `["warn", { max: 2 }]`.
The host validates the options. Each call creates a new rules map and new tuples.
Nested option objects are shared.

Use [`configureRules`](./LINTERS.md#keep-reviews-separate-from-violations) to add
project settings and select warnings for review. Teams that want every new rule enabled
can opt into [plugin defaults](./LINTERS.md#keep-reviews-separate-from-violations).
Teams with different layouts can import a factory such as `modules(options)` above
and call `definePlugin` in their own checkout.

During a rollout, two workspaces may install different versions of the same plugin.
Oxlint requires distinct [registration names](./LINTERS.md#package-names-and-aliases)
for those copies in one lint run. Use the same alias in each workspace's `jsPlugins`,
rule IDs and review settings.

Before publishing, run `npm pack` and install the archive in a separate consumer.
Typecheck its config, check an allowed caller and a rejected caller, then check only
the imported file. This exercises the package exports, peer dependency, guidelines
and native diagnostics together.

## Check resolved dependencies

When both checks match the same import, `firstMatchingImport` gives precedence
to the more specific correction listed first.

```ts
// lint/shop.ts
import { definePlugin, defineRules, firstMatchingImport, noImports } from "bretelles/plugin";

const boundaries = defineRules({
  "view-database": {
    guideline: "Load data in the route loader and pass the result to the view.",
    rule: noImports({ from: "src/views/**", to: "src/server/db.ts" }),
  },
  "view-server": {
    guideline: "Move shared view contracts to src/contracts/.",
    rule: noImports({ from: "src/views/**", to: "src/server/**" }),
  },
});

export default definePlugin({
  name: "shop",
  sources: {},
  rules: firstMatchingImport(boundaries),
});
```

Register the plugin as above and enable `shop/view-database` and `shop/view-server`
in the native config. Each enabled rule keeps its ID and severity. Disabling the first
rule in an override lets the second one report the import. Leave out `firstMatchingImport`
to let both report independently.

Use `noImports(site => ...)` for a custom condition. Return `true` for the default message,
a string or `{ message, guideline }` for a specific finding, and `undefined` to allow the
import. The site includes the resolved files, the original edge and the shared index.
When the index identifies a private workspace target, `site.to` contains that file
even if `site.edge.resolution` is `"undeclared"`. Inspect the resolution to enforce
the package export map. External or unknown targets provide no local file.
`onlyImports`, `onlyImportedBy`, `noRuntimeImport`, `importsAcross` and `publicEntries`
are also native listener factories. All work with `firstMatchingImport`.

### Check a component import

A shared plugin can use the same `noImports` rule across projects. The app
[selects formats](./LINTERS.md#component-formats). For example, let Astro frontmatter
load an invoice but keep the database client out of browser scripts.

```ts
// lint/shop.ts
import { definePlugin, defineRules, noImports } from "bretelles/plugin";

export default definePlugin({
  name: "shop",
  sources: {},
  rules: defineRules({
    "no-client-db": {
      guideline: "Load the invoice in frontmatter and pass the result to the client.",
      rule: noImports(({ edge, importsRuntime }) =>
        edge.region?.role === "client" && importsRuntime("src/server/db.ts")
      ),
    },
  }),
});
```

Enable `shop/no-client-db` in the native config for client scripts. The importer
and diagnostic refer to the physical component. `edge.region` identifies the
[origin of each dependency](./PARSER.md#component-dependencies) and is absent on
ordinary JS and TS imports. For rules based on the host's syntax tree, `onImport`
only sees nodes exposed by that parser.

For file-level checks, `onFile` and `onProject` issues at `1:1` use the document
visit or the first non-empty embedded script. With a script-only linter, a
component without a visited script cannot emit those issues. Use a document
parser such as `vue-eslint-parser` to cover a Vue file with only a template.

### Check type imports

To keep a database type out of views, name the member. This covers `import type`,
inline types mixed with values and re-exports. A whole-module target applies `phase`
to the declaration instead.

```ts
import { noImports } from "bretelles/plugin";

const noDatabaseType = noImports({
  from: "src/views/**",
  to: { file: "src/server/db.ts", member: "DB" },
  phase: "type",
});
```

With `import * as db`, `(db as typeof db).connect()` selects `connect` at runtime.
`type Connection = db.DB` selects `DB` as a type. A dynamic key such as `db[method]`
can refer to any member.

To match any explicit type dependency in a custom condition, test
`edge.phase === "type" || edge.selections.some(s => s.phase === "type")`.

## Choose a helper

| Need | Use |
| --- | --- |
| Restrict methods called by a callback | [`noCallsInCallback`](#check-callbacks-and-call-order) |
| Flag reuse of the outer handle inside a transaction | [`noReceiverInCallback`](#check-callbacks-and-call-order) |
| Order plugin calls in a configuration array | [`requireCallOrder`](#check-callbacks-and-call-order) |
| Separate long local signatures from possible caller contracts | [`maxParameters`](#check-parameter-limits) |
| Inspect a path or a signature | `onFile(check)` or `onEach("signatures", check)` |
| Check host globals or forwarded exports | `noGlobals` or `noForwarding` |
| Read an import or re-export, including mixed type and value imports | `getImports(project, query)` or `matchesImport(edge, query)` |
| Find incoming references to a file or named binding | `getConsumers(project, { file, member })` |
| Check cycles between files or folders | `noCycles({ includeTypes: true })` or `noCycles({ groupBy: "src/*", includeTypes: true })` |
| Require one registration per exported factory call | `referencedOnce({ from, createdBy, in: registry })` |
| Require direct imports for matching modules | `missingImports({ from, matching }, describe)` |
| Check for companion files in each folder | `requireFiles({ in: "src/*", files: ["index.ts"] })` |
| Flag exports used exclusively by tests | `exportsUsedOnlyBy({ from: "src/**", by: "tests/**" })` |
| Inspect the callers behind that finding | `findExclusiveConsumers(project, { from: "src/**", by: "tests/**" })` |
| Build a lookup once per snapshot | `perProject(project => ...)` |
| Inspect syntax specific to the linter | [A complete linter rule](#use-a-native-rule) |

`getConsumers` includes `importsOnly` callers by default. Set `includeImportsOnly: false`
for production-only callers. `findExclusiveConsumers` requires positive evidence of use.
A local read or an ambiguous outside consumer prevents a finding. External consumers of
a published library are invisible to the checkout, so consider a [review](./LINTERS.md#keep-reviews-separate-from-violations).

`requireFiles` checks nonempty folders in the index. Include assets with `pathsOnly`.
The first JS or TS file in path order reports a missing companion. In a folder with only
assets, the first path takes that role. The host must lint that file to report the issue.
Use `importsFrom("src/views/**")` to reuse an importer filter across several checks.

Use the public export name in `createdBy` and `initializedBy`. For
`export default function definePage() {}`, pass `{ file: "api.ts", name: "default" }`.
Both `import make from "./api.js"` and `import { default as make } from "./api.js"`
refer to that factory. A missing factory export fails the check.
Parentheses, type arguments and assertions preserve identity. `(make<Page>)()`
and `api["default"]()` work, as does a registry chain such as `(router.add(a) as Router).add(b)`.
Dynamic keys and user-defined wrappers require a project-specific check.

A custom index can be smaller than the one from `readProject`. Supply `sources` for indexed
import checks and `directExports` for export consumers. `onEach` reads the requested field
from each module. Options include `signatures`, `aliases`, `globals` and `directExports`.
Use `onImport` with a resolver for a lightweight check that only needs the current file.

## Test a native rule

`runLint` from `bretelles/testing` creates a temporary checkout, runs your configured adapter
once and cleans up even when the linter fails. Bring your own assertions. Include both a
permitted caller and a rejected caller to catch accidental changes to a rule’s scope.

```ts
import assert from "node:assert/strict";
import { join } from "node:path";
import { oxlint } from "bretelles/oxlint";
import { runLint } from "bretelles/testing";

const result = runLint(oxlint(), {
  dependencies: ["oxlint"],
  files: {
    ".oxlintrc.json": JSON.stringify({
      jsPlugins: [join(process.cwd(), "lint/shop.ts")],
      rules: { "shop/view-database": "error", "shop/view-server": "error" },
    }),
    "src/server/db.ts": "export const db = {};",
    "src/loaders/cart.ts": 'import "../server/db.js";',
    "src/views/cart.ts": 'import "../server/db.js";',
  },
});

assert.equal(result.failed, true);
assert.deepEqual(
  result.findings.map(({ rule, at }) => [rule, at.file, at.line]),
  [["shop/view-database", "src/views/cart.ts", 1]],
);
assert.match(result.findings[0]?.guideline ?? "", /route loader/);
```

Pass `scope: ["src/server/db.ts"]` to check what the agent sees when it edits only the target.
`runLint` discovers plugins in the fixture's native config. If a shared index is used,
`selected` contains the selected production paths. With `sources: { from: "git" }`
the fixture includes untracked files and respects Git ignore rules. `dependencies` links packages already installed in the
calling project. Supply `root` to resolve them from another directory. In a workspace,
each package resolves from the nearest `node_modules` first, then from parent directories.
Only the named packages are linked into a `runLint` fixture.

A lint violation appears in `findings` with its native severity, location, original diagnostic
and any project guideline. An incomplete run throws. Use the linter's own rule tester for
autofix output, or `createFixture` to run the native command directly.

Use `verifyLint` when you want to test the checkout's existing Oxlint config with
source files only. It runs Oxlint in a temporary project and compares the exact
file, native code, optional help text and number of errors. A skipped file fails
the assertion. Use `runLint` for custom configs, manifests, tsconfigs and targeted checks.

```ts
import { verifyLint } from "bretelles/testing";

verifyLint({
  files: {
    "src/server/db.ts": "export {};",
    "src/loaders/cart.ts": 'import "../server/db.js";',
    "src/views/cart.ts": 'import "../server/db.js";',
  },
  errors: [{ file: "src/views/cart.ts", code: "shop(view-database)" }],
});
```
