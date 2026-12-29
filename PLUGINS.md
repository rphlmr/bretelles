# Write a native linter plugin

Start with a built-in lint rule and attach a guideline if it already detects the problem.
When the project needs its own check, `bretelles/plugin` helps write a native plugin. The
linter activates the rule, visits files, assigns severity and emits the diagnostic.
The project keeps the decision and the guideline in one place.

```ts
// lint/shop.ts
import { crossesBoundary, definePlugin, defineRule, onImport } from "bretelles/plugin";

const boundary = defineRule({
  name: "boundary",
  guideline: "Move shared types to contracts/ and call the public API.",
  create: onImport((site) =>
    crossesBoundary(site, ["ui/**", "storage/**"])
      ? `${site.from} imports ${site.to}.`
      : undefined,
  ),
});

export default definePlugin({ name: "shop", rules: [boundary] });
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
The helper points the linter at the exact specifier. For other AST checks, write a native
`create(context)` that returns listeners and calls `context.report` directly.

`onImport` visits literal imports, type imports, re-exports, dynamic imports and unshadowed
`require` calls. The default resolver uses Node's `createRequire` and skips external packages.
Use `resolve: ({ root, from, specifier, kind, phase }) => ...` for a custom resolver.
For TypeScript paths or cross-file rules, add `sources: {}` to `definePlugin`.
The same plugin factory works with ESLint, Oxlint and Bun.

## Use a native rule

When you need the linter's own types, hooks, options, suggestions or fixes, give
`native` the complete rule. Bretelles passes the same object to the host. You can mix
`native` entries and `create` helpers in one plugin. Each entry takes one or the other.

```ts
// lint/shop.ts
import { defineRule } from "@oxlint/plugins";
import { definePlugin, defineRules } from "bretelles/plugin";

const rename = defineRule({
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
    rename: { guideline: "Use the catalog name.", native: rename },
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
Where supported, its lifecycle callbacks, schema, defaults, suggestions and metadata
stay intact. The optional Bretelles project loader is available through the `create`
helpers. Native rules use the host context.

## Share a project index

```ts
// In lint/shop.ts, keep the boundary rule and replace the plugin export.
import { findReferenceIssues, onProject, referenceFiles } from "bretelles/plugin";

const pages = {
  from: "pages/**",
  createdBy: { file: "api.ts", name: "definePage" },
  in: { file: "app.ts", name: "routes" },
  count: 1,
};

const routes = defineRule({
  name: "routes",
  guideline: "Register each page once in the application router.",
  relatedFiles: (project) => referenceFiles(project, pages),
  create: onProject(({ project }) => findReferenceIssues(project, pages)),
});

export default definePlugin({
  name: "shop",
  rules: [boundary, routes],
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
`bretelles rules` reads only the configuration and plugin metadata. `bretelles check`
builds one index in Node and passes it to the native host, including Bun.

When you run the linter directly, the plugin loads the index on first use and
reuses it per root and plugin instance. For `bun lint`, keep Node 24.24+ on `PATH`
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
to do the same **before** the linter starts. Only the linter executes `create` and the
query. The returned paths never change `project.selected`.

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
      create: publicEntries(options),
    },
    "no-file-cycles": {
      guideline: "Move shared types or values into an independent module.",
      create: noCycles({ includeTypes: true }),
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

## Check resolved dependencies

`defineRules` takes short names. `definePlugin` adds the namespace. Each rule has a
single `guideline` and either a `create` helper or a complete `native` rule. This example
gives precedence to the more specific correction when both checks match the same import.

```ts
// lint/shop.ts
import { definePlugin, defineRules, firstMatchingImport, noImports } from "bretelles/plugin";

const boundaries = defineRules({
  "view-database": {
    guideline: "Load data in the route loader and pass the result to the view.",
    create: noImports({ from: "src/views/**", to: "src/server/db.ts" }),
  },
  "view-server": {
    guideline: "Move shared view contracts to src/contracts/.",
    create: noImports({ from: "src/views/**", to: "src/server/**" }),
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
`onlyImports`, `onlyImportedBy`, `noRuntimeImport`, `importsAcross` and `publicEntries`
are also native listener factories. All work with `firstMatchingImport`.

## Choose a helper

| Need | Use |
| --- | --- |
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
| Inspect syntax specific to the linter | Native `create(context)` visitors |

`getConsumers` includes `importsOnly` callers by default. Set `includeImportsOnly: false`
for production-only callers. `findExclusiveConsumers` requires positive evidence of use.
A local read or an ambiguous outside consumer prevents a finding. External consumers of
a published library are invisible to the checkout, so consider a [review](./LINTERS.md#keep-reviews-separate-from-violations).

`requireFiles` checks nonempty folders in the index. Include assets with `pathsOnly`.
The first JS or TS file in path order reports a missing companion. In a folder with only
assets, the first path takes that role. The host must lint that file to report the issue.
Use `importsFrom("src/views/**")` to reuse an importer filter across several checks.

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
`runLint` discovers plugins in the fixture's native config. If the plugin declares
`sources`, `selected` contains the selected production paths. With `sources: { from: "git" }`
the fixture includes untracked files and respects Git ignore rules. `dependencies` links packages already installed in the
calling project. Supply `root` to resolve them from another directory.

A lint violation appears in `findings` with its native severity, location, original diagnostic
and any project guideline. An incomplete run throws. Use the linter's own rule tester for
autofix output, or `createFixture` to run the native command directly.
