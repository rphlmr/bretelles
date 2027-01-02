# Bretelles

Check the architecture of a JavaScript or TypeScript project. Bretelles reads the whole
dependency graph, even when reporting on one file. It runs independently of your linter.

## Run your first check

Use Node 24.24+ from the root of a trusted project. Bretelles executes
`bretelles.config.ts`. The generated file uses ES modules. In a **new**
directory, run `npm init -y` and `npm pkg set type=module` first. If your
existing package explicitly uses CommonJS, the generated imports will fail.
Keep your application's module format intact.

```sh
npm install --save-dev --save-exact bretelles@0.6.0
npx --no-install bretelles init
npm pkg set scripts.check:architecture="bretelles check"
npm run check:architecture
```

For React, use `npx --no-install bretelles init --react` in place of the init
command above. The [React preset](PRESETS.md#react) checks for state feedback
across effects. Effects and default React imports are allowed.
Init creates only the config and refuses to overwrite it.
If you already have a check script, add `bretelles check` to it. Commit the
config, manifest and lockfile. In CI, run `npm ci` and the same check as locally.

## Find and extend presets

List the installed policies, inspect a complete example or build a local
extension. These commands use the [packaged guide](PRESETS.md) and work
offline without evaluating the project's config.

```sh
npx --no-install bretelles presets
npx --no-install bretelles presets hosts
npx --no-install bretelles presets extend
npx --no-install bretelles presets workflows --json
```

Use `presets` for shared decisions and `rules` for a specific local check.
`definePreset({ extends: [headlessFeatures()], rules: [...] })` keeps the
inherited conventions and adds your rules. Use `bretelles check --discover`
to see which files and checks your project actually uses.

## Share business operations across a UI and a CLI

Use `npx --no-install bretelles init --headless` for features whose business
logic runs without a UI. Add `--react` for a React host. This generates
the following policy with both flags.

```ts
import { defineProject } from "bretelles";
import { headlessFeatures, workflows, react } from "bretelles/presets";

const under = "src/features";

export default defineProject({
  presets: [headlessFeatures({ under }), workflows({ under }), react()],
});
```

For example, orders owns the price. A CLI and a screen can call the same
operation. Only the feature can import its internal price table.

```ts
// src/features/orders/contract.ts
export const unitPriceInCents = 1200;
```

```ts
// src/features/orders/quote.public.ts
import { unitPriceInCents } from "./contract.ts";

export function quote({ quantity }: { quantity: number }) {
  return { totalInCents: unitPriceInCents * quantity };
}
```

```ts
// src/cli/quote.ts
import { quote } from "../features/orders/quote.public.ts";

console.log(quote({ quantity: 2 }).totalInCents);
```

```tsx
// src/renderer/quote.tsx
import { quote } from "../features/orders/quote.public.ts";

export function Quote({ quantity }: { quantity: number }) {
  return <output>{quote({ quantity }).totalInCents}</output>;
}
```

Try importing `../features/orders/contract.ts` from the CLI. Expect
`private_import`. Move the calculation back into `quote.public.ts` and
call it from the CLI. Keep React and JSX in the renderer.

Change `under` to match your feature roots. Use `hosts()` to isolate Desktop,
CLI and MCP, and `electronIpc()` for desktop transports. See [Presets and rules](PRESETS.md) for what each preset
checks, an equivalent hand-written policy, and how to migrate an existing project.

## See a boundary fail

The starter treats `src/catalog` and `src/basket` as separate features.
Try these three files in an empty project.

```ts
// src/catalog/service.ts
export const internalPrice = 1200;
```

```ts
// src/catalog/api.public.ts
import { internalPrice } from "./service.ts";
export const priceInCents = () => internalPrice;
```

```ts
// src/basket/page.ts
import { internalPrice } from "../catalog/service.ts";
export const total = (quantity: number) => internalPrice * quantity;
```

Run `npm run check:architecture`. Expect `private_import` in the basket.
Catalog owns the price implementation. Let the basket use its public API.

```ts
// src/basket/page.ts
import { priceInCents } from "../catalog/api.public.ts";
export const total = (quantity: number) => priceInCents() * quantity;
```

Run the check again. It should pass. The default starter without `--headless` also accepts `contract.ts`
as a public entry. Define the contract there directly. Simply re-exporting
a private implementation from a public file triggers `public_forward`.

## Adapt the policy to your project

Start with two features that already interact. Inspect what Bretelles sees
before changing the policy. Substitute your own paths below.

```sh
npm run check:architecture -- --discover
npm run check:architecture -- --explain src/basket/page.ts
npm run check:architecture -- --trace-imports src/basket/page.ts
```

Discovery lists candidate boundaries without writing files. Check the owner
and visibility with `--explain`, then confirm where imports resolve with
`--trace-imports`. A path filters the report. The graph still covers the project.

On clean code, `--explain` also lists each named rule in order, where it
came from, its criteria and the team's written advice. Check `eligible`
for your file. `excluded` means a file exception matched. `outside` means
the rule targets other files. `unknown` means the scanner cannot decide
without running more project code. A public entry is a candidate to inspect.
Use the team's message to choose the intended entry.

With `--json`, read `coverage` in either command. `--discover` and
`project.discover().coverage` give project-wide counts and marked owners.
Check `missing` for absent callers or registries and `missingTargets` for
absent files named by `imports({ to })`. An eligible caller can have a stale
target after a rename. `--explain` adds the status of each selected file. A rule
with zero eligible files may have a typo or describe future code. Use
[a policy test](PRESETS.md#turn-a-team-decision-into-a-check) to require a real caller.

If every file under `src` must belong to a known layer, use
[`forbid-file`](PRESETS.md#reject-unclassified-files) to reject new folders
outside those selectors. For a registry that must load declarations at startup,
set [`registryImport: "side-effect"`](PRESETS.md#operationregistry) and test
the built startup module.

Use `--trace-imports` to compare an import's written name, selected tsconfig,
project target and [external package identity](PRESETS.md#verify-how-an-import-resolves).
An external name can be unresolved. Use `imports({ resolvedPackages: ["pg"] })`
to cover a verified alias such as `#db`. Existing `packages` filters still read
the written name.

### Map your folders

For a project without `headlessFeatures()`, suppose features live in
`app/modules` and expose `index.ts`. Add this
property inside `defineProject({ ... })` in `bretelles.config.ts` and import
`matches` from `bretelles`.

```ts
layout: {
  rootWorkspace: "package",
  composition: [],
  production: ["app"],
  ownership: [{ under: "app/modules", by: "feature" }],
  publicEntries: matches(/^app\/modules\/[^/]+\/index\.ts$/),
},
```

Verify that `app/modules/basket/page.ts` can use `../catalog/index.ts`
and still fails on `../catalog/service.ts`. Keep both cases in your tests.

### Add a rule your team owns

For example, orders should receive a repository instead of making HTTP
requests from domain code. Here is a complete React project config.
Omit the React import and `presets` outside React.

```ts
import { defineProject, defineRules, files } from "bretelles";
import { maxParameters } from "bretelles/signatures";
import { react } from "bretelles/presets";

export default defineProject({
  rules: [
    maxParameters({ max: 2 }),
    defineRules({
      "orders/no-http": {
        kind: "forbid-global",
        from: files({ under: "src/orders/domain" }),
        names: ["fetch"],
        message: "Pass an order repository to the domain.",
      },
    }),
  ],
  presets: [react()],
});
```

Try `export const load = () => fetch("/orders")` in
`src/orders/domain/load.ts`. The check should report `orders/no-http` with
the message above. Change the function to receive a loader or move the HTTP
call to an adapter outside the domain. Run the check again. Adjust `from`
to match your actual domain path.

Run `bretelles presets extend` for a [tested local import rule](PRESETS.md#turn-a-team-decision-into-a-check).
It pairs `testProject` with `testAdoption` from `bretelles/testing` to catch a
removed rule, a misspelled selector or a missing caller on otherwise clean code.
Include the policy test in the same check as `bretelles check`. Discovery can
return success while listing violations.

Use [`forbid-reachable-import`](PRESETS.md#restrict-a-dependency-path) when the same
service can read a database for one caller but must never bring it into another
caller's graph. The check reports a shortest path and the rule's advice.
`forbid-import` continues to check direct imports only.

## Choose where a check belongs

- Keep syntax, formatting and general lint rules in your existing tools.
- Core checks include private imports, workspace exports, unresolved imports, cycles,
  production dependencies on tests and inline lint suppressions. Explicitly approve
  startup wiring with `defineWiring`. Use `layout` for ownership and `inventory:
  { source: "git" }` for tracked and unignored new files.
- Plugins provide `maxParameters` and `namedOptions` from `bretelles/signatures`,
  `kebabCasePaths` from `bretelles/paths`, `explicitMembers` from `bretelles/contracts`
  and `noJsx`, `effectCycles` and `noProductEffects` from `bretelles/react`. Choose one
  owner for each check. Signature reviews are advisory for externally imposed calls.
- `presets` apply reusable rules and conventions. Keep project-specific decisions
  in `rules`. Project rules take priority on matching imports. Duplicate
  source checks are errors. Use `react({ effects: "forbid" })` to reserve effects
  for adapters. The [import scope](PRESETS.md#reserve-effects-for-adapters)
  is independent of feedback detection.
- Use `bretelles/testing` for fixture, layout, rule, adoption and consumer tests,
  `bretelles/portability` for portable module contracts and `bretelles/adoption`
  for comparing findings. `project.inspect({ root })` exposes sources, dependencies,
  issues and reviews. Keep product-specific checks in the consumer.

For a resolved local data file such as a JSON import, `dependency.asset` gives
the project-relative path after compiler aliases and loader bases are resolved.
It does not add a source to the graph or change `dependency.target`. Built-ins,
installed packages and missing files have no local asset path.

### Collect strings for a project check

Use `inspectWithStringLiterals` when a local check needs source strings alongside
the normal report. It shares the compiler traversal. The optional `from` selector
limits only the strings collected from selected implementation files. It does
not change which dependencies or violations appear in the report.

```ts
import { files, inspectWithStringLiterals } from "bretelles";
import project from "./bretelles.config.ts";

const { report, literals } = inspectWithStringLiterals(project, {
  root: process.cwd(),
  from: files({ under: "src/view" }),
});

const labels = new Set(literals.filter((site) => site.kind === "string").map((site) => site.value));
```

Each site includes `file`, one-based `line` and `column`, and `arrayElement` for a
direct element of an array literal. The `value` is the decoded text of a string or
a template without substitutions. For an interpolated template, `kind` is
`"template-prefix"` and `value` stops at the first substitution. JSX attributes decode
character references. Tagged segments without a cooked value are skipped. Comments, directive prologues and test files are excluded. Imports, object keys and type literals can contribute
strings. The API does not infer what a call means or evaluate expressions.
The separate `literals` array can contain private text. Keep it local. Ordinary
reports and CLI output never include this inventory.

## Run in CI

Run the CLI from a trusted directory. It executes that directory's config, including
when inspecting another checkout with `--root`. Use `check --json` for automation.
Exit 0 means success, 1 means violations or stale debt, 2 means invalid input or an
incomplete scan. Run `check --help` for all modes.

Compare the existing and proposed checks on real consumers and deliberate violations.
For reviewed legacy debt, use `check --baseline init` once, commit the baseline,
then run `check --ratchet --base <protected-sha>` in CI. Use `check --baseline prune`
to remove resolved entries. The default check remains strict.

## Advanced configuration

Use `readImportSpecifiers([{ file, text }])` from `bretelles` for literal imports in a supplied batch of source files, including tests and declarations. It returns file, line, column and specifier, skips computed loads and reports syntax errors. Use the project graph for resolution and ownership.

Use `indexLayout` when you already have the complete file list and need owners
or roles without opening any files. Supply project-relative paths and literal
workspace directories. The optional `layout` accepts the same settings as
`defineProject`.

```ts
import { indexLayout } from "bretelles";

const sources = indexLayout({
  files: ["web/cart/lines/price.ts", "web/cart/lines/view.public.ts"],
  workspaces: ["web"],
  layout: { extend: { featuresIn: ["web"] } },
});

sources.get("web/cart/lines/price.ts")?.owner; // "web/cart/lines"
```

The map includes test targets and skips declarations and non-source files.
A public entry can change the owner of nearby files, so look up a subset
after indexing the full list. Use `project.inspect()` for workspace discovery,
presets, rules and import resolution.

A custom layout can supply `testFiles(file)` to replace the default test convention.
The result applies to graph targets, implementation discovery and ownership markers.
With `by: "layer"`, the directory named by `under` is a container by default.
Adding `src/domain/` keeps `src/shop/` and `src/cart/` independent. For a single
feature such as `under: "src/orders"`, set `root: "owner"` to group adjacent
folders like `tasks/` and `log/` when a direct layer such as `domain/` contains
an implementation. Without a direct layer those folders stay independent.
For signatures, `reviewInterface(name, kind)` receives `function-type`, `method`,
`call` or `construct`. Return true only for externally imposed signatures.
