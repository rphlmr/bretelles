# Architecture presets

A feature owns an operation that can run without a screen. A renderer,
CLI or server calls its public API. The feature keeps its state, policy
and implementation private. See the [orders example](README.md#share-business-operations-across-a-ui-and-a-cli).

Start with `bretelles init --headless` in a new ESM project. Add `--react`
when the project has a React host. For an existing config, edit its
`presets` and remove overlapping checks from `rules`. Run
`bretelles check --discover` and check a real caller with
`bretelles check --explain src/cli/quote.ts`.

## What goes where

| Use | When | Example |
| --- | --- | --- |
| `presets` | Several projects share a policy. Supply the paths and names the project owns. | `headlessFeatures({ under: "src/features" })` |
| `rules` | You need one check or a project-specific exception, message or restriction. | `namedOptions()` or `defineRules({ ... })` |
| A plugin export | A check needs syntax or type information beyond import selectors. Use the helper in `rules` or a preset. | `namedOptions` from `bretelles/signatures`, `noJsx` from `bretelles/react` |

Presets use the same engine as project rules. The first matching import
restriction supplies the diagnostic. Project rules come first, followed by
presets in declaration order. Duplicate source checks are configuration
errors. For a shared local policy, `definePreset` accepts `rules` and a
synchronous `rulesFor` factory for checks that need the current inventory.

Use `bretelles presets` to list the built-ins and `bretelles presets hosts`
for one example. Add `--json` for structured output. These commands work
without loading project code. Use `bretelles presets extend` to build a
reusable local policy.

## headlessFeatures()

Keep business operations independent of the UI and expose a small public API.

```ts
import { defineProject } from "bretelles";
import { headlessFeatures } from "bretelles/presets";

export default defineProject({
  presets: [headlessFeatures({ under: "src/features" })],
});
```

- **Inside `under`**, `headlessFeatures()` rejects JSX and direct imports
  from React, React DOM, Electron, `@xstate/react` and `@xstate/store-react`, including type imports
  and package subpaths. Move bindings to a host. Set `under` to a directory
  or a list of directories. It defaults to `src/features`.
- **Across the project**, only named `*.public.*` modules are public.
  `contract.ts` stays private. Define the operation at its public entry.
  Forwarding a private implementation or renaming an existing public type
  triggers a diagnostic. Paths use strict kebab-case. Objects marked by
  `[contractGroup]` require explicit lower camel case members. Change the
  markers with `contractGroups: ["myGroup"]`.
- **Signatures** allow at most two positional parameters. Optional
  TypeScript inputs, including trailing defaults, belong in an options
  object. Change `save(id, force?: boolean)` to
  `save(id, options?: { force?: boolean })`. Destructuring works too.
  A type used as an options record must resolve to named data properties.
  Arrays, callables and class instances are positional values. Review
  callback signatures imposed by a framework. Use `reviewInterface(name, kind)`
  only for interfaces owned by another caller.

The starter adds `under` to its feature roots. A full `layout` controls
ownership itself. Declare matching roots there and set `publicEntries` to
`"public-only"` or a selector that narrows it. Check `--explain` for
one public entry and its closest private sibling. A path filter limits
reported findings while the checker still builds the full graph.

A workspace export into these feature roots must also point at a public
entry. Exports outside the roots follow the project's package policy.
Use `hosts()` for local host directories and `workflows()` for workflow
owners. The `--headless` starter includes both `headlessFeatures()` and
`workflows()`.

## workflows()

Keep XState private and move network calls and timers out of marked workflows.

```ts
import { defineProject } from "bretelles";
import { workflows } from "bretelles/presets";

export const entries = { under: "src/features", marker: "workflow.public.ts" };
export default defineProject({
  presets: [workflows({ ...entries, dependencies: [] })],
});
```

The `workflow.public.ts` marker identifies its owner. Inject I/O through
ports. Let the machine own delays and retries. The check covers network
globals, global timers and runtime imports of Node timers. All public
entries under `under` must keep direct `xstate` and `@xstate/react` imports
private, even without a marker. Change `marker` for another filename.
Use `publicUnder` for additional public roots, such as a renderer.
The renderer can still subscribe to a store with `@xstate/store-react`.

With `dependencies: []`, a workflow may import its own files and external
`xstate`. List other allowed packages or workspace exports when needed.
Omitting `dependencies` leaves imports open to the other checks.

### Check the inferred API

An actor returned by a private helper can leak through an inferred return
type. For TypeScript projects with a marked workflow, add this test beside
the config above and run `node --test workflow-api.test.ts` in the normal
check. Share just the entry selector with the source preset.

```ts
// workflow-api.test.ts
import { testDeclarations } from "bretelles/testing";
import { entries } from "./bretelles.config.ts";

testDeclarations({ entries, allowPackages: [] });
```

The test emits declarations in memory and follows reachable files.
Permit only external packages intended for consumers in `allowPackages`.
Keep XState private even when the implementation imports it. The test
requires resolvable types, uses strict TypeScript with bundler resolution
and fails if no entry matches. It runs separately from the source scan.
Check a working API that returns business data. Temporarily return the
actor instead and expect a path from the public entry to `xstate`.
Use a behavioral test for late results after cancellation.

## react()

Check for state feedback across React effects. Restrict imports only when requested.

```ts
import { defineProject } from "bretelles";
import { react } from "bretelles/presets";

export default defineProject({ presets: [react()] });
```

The default has changed. `react()` and `init --react` allow effects and default
React imports. They check `useEffect` and `useLayoutEffect` for updates that
can trigger the same effect again, directly or through other effects.
Use `react({ detectCycles: files({ under: "src" }) })` to select files or
`detectCycles: false` to turn this check off.

### Read a feedback path

For example, fetching metrics with dependencies `[dateRange, metrics]` and
calling `setMetrics(res.data)` in the response can start another request.
The same fetch with `[dateRange]` has no such path if it only reads the range.
Keep every reactive input the effect reads. Separate request inputs from
results, derive values during render when possible, or guard writes so they
converge. Keep [exhaustive-deps](https://react.dev/reference/eslint-plugin-react-hooks/lints/exhaustive-deps)
enabled.

- A blocking `react/effect-cycle` finding connects unconditional synchronous
  changes such as increments, toggles and fresh arrays or objects. An effect
  with no dependency array runs after every commit. An empty array describes
  mount-only setup.
- A non-blocking review marks less certain paths, including promise results,
  competing writes, inverse changes and fresh array or object dependencies. Two effects
  copying each other's values may settle or alternate depending on initial state.
  A path alone cannot establish that execution continues forever.
- `check --json` puts `effect_cycle` in `issues` or `reviews` with `ruleId`,
  `confidence` (`high` or `potential`), `component` and an ordered `cycle`.
  Each step identifies the triggering state, effect, intervening calls, setter
  or dispatch and next state. Locations include file, line and column.
  For a dispatch, `cycle[].update.reducer` locates the reducer. Expect one
  explanatory path per connected feedback group, prioritizing blocking paths.

The check follows named, renamed, default and namespace imports from `react`,
local `const [value, setValue] = useState(...)` pairs, simple aliases, functional
updates, direct local calls, promise continuations and simple `await` paths.
It also recognizes two narrow cases where the update depends on the previous
state supplied by React.

- A called `useCallback(() => setCount(n => n + 1), [])` helper performs a
  single functional update. A callback that captured `count` could keep
  writing the same value.
- A `dispatch()` call without an action runs an inline reducer such as
  `useReducer(n => n + 1, 0)`.

Both cases support adding or subtracting a positive numeric literal and
boolean negation. The state must still trigger the effect, directly or
indirectly. A stable callback in the dependency list alone is insufficient.

The check stays inside one component or custom hook. It skips guarded paths,
cleanup functions, event registrations, unknown callbacks and updates like
`setCount(count)`. It does not infer arbitrary derived data, `useMemo` inputs,
action-dependent reducers, hook wrappers or interactions across components or modules.

### Reserve effects for adapters

Use `react({ effects: "forbid" })` to forbid runtime access to `useEffect`,
`useLayoutEffect` and `useInsertionEffect`, including through a namespace.
Default imports and opaque loads can expose every hook and are restricted too.
Named imports and statically known namespace access to other members remain available.
To allow a reviewed adapter, scope just the import policy with `from`.

```ts
import { defineProject, files } from "bretelles";
import { react } from "bretelles/presets";

export default defineProject({
  presets: [
    react({
      effects: "forbid",
      from: files({ except: ["src/clock/binding.ts"] }),
    }),
  ],
});
```

Supplying `from` alone also opts into the import restriction. With
`effects: "allow"`, use `detectCycles` to select files. The adapter still gets
feedback checks by default. A rejected effect import takes precedence over
feedback through that import. For individual rules, use `noProductEffects({ from })`
or `effectCycles({ from })` from `bretelles/react`. Register each check once.
Test the adapter's cleanup.
Use [`forwards`](#keep-a-capability-in-an-adapter) to stop the adapter
from handing `useEffect` directly to another caller.

The import restriction matches the written name `react`. If a package import such as
`#view` resolves to React, add a `forbid-import` rule in the same scope
with `target: imports({ resolvedPackages: ["react"] })`, `phase: "runtime"`
and `members: ["useEffect", "useLayoutEffect", "useInsertionEffect", "default"]`.
Check the alias in `--trace-imports` and exercise it in your policy test.

### Test a decision at the caller

The renderer can copy the pricing formula and still pass all import checks.
If the orders feature discounts ten or more items, exercise the real presenter
on both sides of the threshold. In `src/renderer/total.test.ts`, compare what
it displays with the feature's public result. Test the rate in the feature.

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { quote } from "../features/orders/quote.public.ts";
import { displayedTotal } from "./total.ts";

test("the screen shows the orders price", () => {
  for (const quantity of [9, 10, 11]) {
    assert.equal(displayedTotal(quantity), quote({ quantity }).totalInCents);
  }
});
```

Try a copied discount with `quantity > 10`. Only the case at ten fails.
Delegate to `quote` to keep one owner for the decision.

## hosts()

Separate Desktop, CLI, MCP and server code while sharing application operations.

```ts
import { defineProject } from "bretelles";
import { headlessFeatures, hosts, workflows } from "bretelles/presets";

const under = "src/features";
export default defineProject({
  presets: [
    headlessFeatures({ under }),
    workflows({ under }),
    hosts({
      application: { under, shared: true },
      desktop: { under: ["src/desktop", "src/renderer"], packages: ["electron", "react", "react-dom"] },
      cli: { under: "src/cli" },
      mcp: { under: "src/mcp" },
      server: { under: "src/server" },
    }),
  ],
});
```

Keep the roots disjoint. Only listed scopes participate. Each host can use
shared operations. Shared code cannot import a host, and hosts cannot import
one another, even through type imports or resolved aliases. Reserve host
packages and their subpaths with `packages`. Remove hosts the project lacks.

If JSX is forbidden in a host, add `noJsx({ from: files({ under: "src/cli" }) })`
from `bretelles/react` to `rules`. A TSX transform can add `react/jsx-runtime`
after the source scan. To keep Node out of a host, also check
`process.getBuiltinModule` with `forbid-global` and restrict platform packages
at the boundary. Bretelles stops at external packages, so `builtin: true` alone
cannot see builtins loaded inside a driver.

The CLI, MCP tool and desktop adapter can all import
`../features/orders/quote.public.ts`. Import a renderer module from the
CLI and expect `hosts/desktop`. Move the shared decision into the feature.
Use `electronIpc()` for IPC owners within Desktop. Test which operations
each host actually exposes, including denied requests.

## electronIpc()

Reserve Electron IPC handlers, the preload bridge and IPC calls for named owners.

```ts
import { defineProject } from "bretelles";
import { electronIpc } from "bretelles/presets";

export default defineProject({
  presets: [
    electronIpc({
      under: ["src/desktop", "src/renderer"],
      ipcMain: ["src/desktop/main/channels.ts"],
      contextBridge: ["src/desktop/preload/bridge.ts"],
      ipcRenderer: ["src/desktop/preload/transport.ts"],
    }),
  ],
});
```

Grant exact files inside the selected roots. Omitted grants stay closed.
Use named runtime imports. An opaque load or default import cannot prove
which capability it uses. Keep channel names, request validation, dispatch
permissions and product-specific bridge restrictions in the project.
If an authorized file must expose only business calls, add a
[forwarding restriction](#keep-a-capability-in-an-adapter).

With `includeInlineTypes: true`, a runtime statement such as
`import { type ipcMain, shell } from "electron"` also needs the grant for
`ipcMain`. A standalone `import type` stays outside the grant check.

## operationRegistry()

Require runtime registration of feature operation declarations.

When `verbatimModuleSyntax` preserves loads with inline type specifiers, use
`includeInlineTypes: true` to apply both declaration and registration checks to
these bindings. The default checks value selections. A separate `import type`
never triggers registration.

Custom `forbid-import` rules can opt in with `members`, `phase: "runtime"` and
`includeInlineTypes: true`. For `require-registration`, set `members` and
`includeInlineTypes: true`. These rules also check inline names when a package
resolves types and runtime code to different files. The type bindings stay on
their type edge and are available as `inlineTypes` on the runtime edge.

Suppose `operationsFor` binds a feature to a runtime. Each declaration
belongs in an `operations.public.ts` file. The team wants an explicit load
of each declaration when the registry starts. Put both checks in the preset.

```ts
import { defineProject } from "bretelles";
import { operationRegistry } from "bretelles/presets";

export default defineProject({
  presets: [
    operationRegistry({
      under: "src/features",
      target: "@shop/operations",
      members: ["operationsFor"],
      registry: "src/composition/operations.ts",
      registryImport: "side-effect",
    }),
  ],
});
```

Here are the equivalent checks in `rules`. Choose this form when your
project needs different selectors or specific instructions.

```ts
import { defineProject, defineRules, files } from "bretelles";

const under = "src/features";
const binding = { target: "@shop/operations", members: ["operationsFor"] };
export default defineProject({
  rules: [
    defineRules({
      "operations/declaration": {
        kind: "forbid-import",
        from: files({ under, except: [{ endsWith: "operations.public.ts" }] }),
        ...binding,
        phase: "runtime",
        message: "Declare feature operations in a file ending in operations.public.ts.",
      },
      "operations/registration": {
        kind: "require-registration",
        from: files({ under }),
        ...binding,
        registry: "src/composition/operations.ts",
        registryImport: "side-effect",
        message: "Load the operation declaration with a top-level side-effect import in src/composition/operations.ts.",
      },
    }),
  ],
});
```

Use `registryImport: "side-effect"` for registrations that must be loaded
explicitly. Write `import "../features/orders/operations.public.js";` at the
top level. A standalone top-level `await import("…");` or recognized
`require("…");` also counts. Use a literal path to the declaration itself.
Bound imports, re-exports, conditional loads, unawaited `import()` calls
and calls inside functions fail this check, even if a particular build runs them.

Omit `registryImport` to accept any direct runtime dependency, including
a lazy import. An `import type` fails either way. For a local binding with
aliases, use `moduleRef("src/runtime/bind.public.ts", "@shop/operations")`
from `bretelles` as `target`. Set `when: "registry-exists"` only when a
checkout can legitimately omit the registry.

### Check the built startup module

The static check cannot prove the application runs the registry or that
the declaration calls `operationsFor`. A lazy `() => import(...)` can stay
unused. An inline `import { type orders }` can disappear during emit with
`verbatimModuleSyntax: false`. Exercise the built startup module as well.

For example, put this test in `src/registration.test.ts` when the registry
exposes `registered()` to list the registered operation names. Adapt the
assertion to your runtime. Run `node --test dist/registration.test.js` in a
fresh process so a previous import cannot pre-register a feature.

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { registered } from "./composition/operations.js";

test("startup registers orders once", () => {
  assert.deepEqual(registered(), ["orders"]);
});
```

If a local adapter calls `operationsFor`, include that adapter in the
declaration selector too. Scope a check to the registry to see all missing
registrations. Use the full check in CI.

## layers()

Keep the domain and application independent of technical adapters.

For `server/orders/domain`, `server/orders/application` and
`server/orders/adapters`, map ownership explicitly.

```ts
import { defineProject } from "bretelles";
import { layers } from "bretelles/presets";

export default defineProject({
  layout: {
    rootWorkspace: "package",
    production: "all",
    publicEntries: "public-only",
    ownership: [{
      under: "server",
      by: "layer",
      layers: ["domain", "application", "adapters", "infrastructure"],
      standalone: ["composition"],
    }],
    composition: ["server/composition"],
  },
  presets: [layers({ infrastructure: "infrastructure", packages: ["pg"] })],
});
```

The domain cannot depend on application code or Node builtins. Both
layers must stay independent of adapters, composition, selected infrastructure
and listed packages. Use ports. Keep adapters private and declare the exact
`allowWiring` edges composition needs. Omit `infrastructure` from both
lists when that layer does not exist.

## portableModule()

Restrict a module to an explicit file set and its declared external dependencies.

Share one list between the import check and a real isolated consumer.

```ts
import { defineProject } from "bretelles";
import { definePortableModule } from "bretelles/portability";
import { portableModule } from "bretelles/presets";

export const pricing = definePortableModule({
  files: ["src/features/orders/contract.ts", "src/features/orders/quote.public.ts"],
});
export default defineProject({ presets: [portableModule(pricing)] });
```

Only listed files and exact external names in `dependencies` are allowed,
including type imports. In a Node test, import `pricing` from the config
and `testConsumer` from `bretelles/testing`. Call
`testConsumer(pricing, { entry: "fixtures/consumer.ts", runtime: "node" })`.
The fixture runs at the temporary project root. Import the public operation
and assert its result. Use `testDeclarations` to inspect inferred public types.

## Extend a preset

Add one project rule alongside existing presets or share the combination with `definePreset`.

Start with [a tested team rule](#turn-a-team-decision-into-a-check) and
[check its scope](#read-rule-coverage) on the real caller. For indirect
imports, see [dependency paths](#restrict-a-dependency-path). For public
APIs, check [forwarded values](#keep-a-capability-in-an-adapter) and
[the result visible to consumers](#test-a-public-result).

```ts
import { definePreset, defineProject, defineRules, files } from "bretelles";
import { headlessFeatures, workflows } from "bretelles/presets";

const under = "src/features";
export const shop = definePreset({
  extends: [headlessFeatures({ under }), workflows({ under })],
  rules: [
    defineRules({
      "shop/orders-network": {
        kind: "forbid-global",
        from: files({ under: "src/features/orders" }),
        names: ["fetch"],
        message: "Pass the orders client to the operation.",
      },
    }),
  ],
});

export default defineProject({ presets: [shop] });
```

The extension retains inherited ownership conventions, source checks and
inventory-dependent rules. Matching import restrictions run in order,
starting with the project's own rules, then the extension, then its parents.
To change an individual setting, configure the parent before extending it.
Register each rule ID and source check once. For independent local decisions,
use `defineProject({ presets: [...], rules: [...] })` directly.

### Turn a team decision into a check

Start with one caller. Run `bretelles check --explain --trace-imports src/ui/orders.ts`.
Read the config and agree on the closest allowed change. Can a service import the
database? Can the screen import that service? The following decision forbids **direct**
database imports from the UI and keeps the service free to use the database.
Keep existing presets and add this group to `rules` in `bretelles.config.ts`.

```ts
import { defineProject, defineRules, files, imports } from "bretelles";

export default defineProject({
  rules: [
    defineRules({
      "ui/no-database": {
        kind: "forbid-import",
        from: files({ under: "src/ui" }),
        target: imports({ to: files({ under: "src/database" }) }),
        message: "Use the injected orders client. Only the service reads the database.",
      },
    }),
  ],
});
```

Save `policy.test.ts` beside the config. Adapt the two existing file paths and
the import to your project. `testProject` checks the decision with a pair of
fixtures. `testAdoption` tries the import in the actual screen in memory,
including the project's aliases and ownership. It needs no saved baseline.

```ts
import { testAdoption, testProject } from "bretelles/testing";
import project from "./bretelles.config.ts";

const file = "src/ui/orders.ts";
const target = "src/database/client.public.ts";
const database = { [target]: "export const query = () => 42;" };
const read = 'import "../database/client.public.ts";';
const rejection = { code: "restricted_import", ruleId: "ui/no-database" } as const;

testProject(project, {
  name: "Only the service can read the database directly",
  valid: [{ ...database, "src/services/orders.public.ts": read }],
  invalid: [{ files: { ...database, [file]: read }, at: [{ file, line: 1, ...rejection }] }],
});

testAdoption(project, {
  name: "The current orders screen is covered",
  cases: [{ file, append: read, expect: { reject: { target, phase: "runtime", ...rejection } } }],
});
```

Run `bretelles check && node --test policy.test.ts` as part of the project's normal check.
Remove the rule in a disposable copy. The test should fail with `ui/no-database`.
Try moving the caller. A fixture alone still passes when its original path disappears.
Test the caller's use of the injected client separately if the call itself matters.

| Decision | Tool |
| --- | --- |
| Choose files, roles or exceptions | `files({ under, role, except })`. Every condition must match. Prefer an exact exception path |
| Choose an import | `imports({ to })` for an indexed file, `specifier` for the written name, `packages` for names and subpaths, `builtin: true` for Node builtins |
| Reject an unclassified file | [`forbid-file` with the team's folder selectors](#reject-unclassified-files) |
| Keep a file private, block a global, require a registry import | `keep-private`, `forbid-global`, `require-registration` |
| Verify an alias, owner or workspace | `testLayout` checks the expected role and resolved imports in a fixture |
| Test one rule in its real order | Pass `project` to `testRule`. An isolated rule can still pass after removal from the config |
| Check public types or portability | Run `testDeclarations` or `testConsumer` in the normal check |

### Read rule coverage

Run `bretelles check --explain --json src/ui/orders.ts`. Look up your rule ID
in `coverage`. Entries follow declaration order, with project rules first.
`eligible` counts matching origin files across the project, even without imports.
For `forbid-file` every match is a violation, so zero eligible files can be
the desired result. For `keep-private` only entries can violate the rule. A registration guarded by
`when: "registry-exists"` is inactive when its registry is absent. Test files
participate only as targets. Selecting only tests returns an explanation and exit 2.

`selected` gives each requested file's status. `excluded` counts file exceptions.
`exceptedImports` counts observed top-level `imports({ except })` exclusions,
and `findings` counts strict diagnostics in this report. For a direct import the
first matching rule wins. Check the issue's `ruleId` before changing an exception.
Subsequent rules can still protect other bindings in a baseline.

After a rename, check both sides of the rule. `missing` lists absent exact
origins and registries. `missingTargets` lists absent local files named by
`imports({ to: "src/database/client.ts" })` or `to: files({ only: [...] })`,
including positive `anyOf` alternatives. An exception, a custom selector
or a `targetPath` that could refer to a package gives no such guarantee.
These counts and lists explain coverage. They do not change the exit code.

Custom predicates appear as `{ "custom": true }`. Only actual calls count.
`unknown` includes files for which a custom selector has no reliable result.
A dynamic message appears as `null` until a real diagnostic supplies advice.
`--discover` summarizes all named rules, including scopes with zero matches,
without changing the verdict or adding constraints to a baseline.

### Review a refactor

After moving or splitting a caller, check the new path with `--explain` and
rerun the full project check. Keep an example of a forbidden change at the
new location, even if the old file still exists. Exercise the import syntax
used by the caller. For an injected client, also assert that the screen
calls the supplied client and returns its result.

| Change | What to verify |
| --- | --- |
| Rename to `*.public.ts` or add a workspace export | Both can publish a file. Limit entries in the layout or use `keep-private`. Check the role and workspace with `testLayout`. |
| Extract a shared helper | Owner cycles follow the imported symbol through re-exports. A local wrapper in an unowned file can hide a relationship. Give shared code an owner and an explicit entry. |
| Move a host, workflow or standalone tool | Check host roots, the marker at the owner root and exact portable file lists. A `testing` directory is a test scope by default. A custom `testFiles` replaces the full convention. |
| Rename a contract marker or compute a global key | `contractGroups` uses local names, including import aliases. Prefer literal keys for global access. An injected local named `fetch` is a different binding. |
| Change a computed loader | `reviewDynamicImports` covers one call of that kind in a file. The target can change while the review stays green. Read `reviews`, prefer a table of literal imports and test the allowed keys. |
| Combine value and type imports | `import type` creates a type edge. `import { type Row, normalize }` can have a runtime edge with a type selection. In `forbid-import`, use `members: ["Row"], phase: "type"` for that selection. Omit `phase` to block both. |

For any type selection from one particular module, check the resolved target
and `dependency.selections.some(s => s.phase === "type")` in a custom
`target`. Inspect the trace for separate type and implementation destinations.

### Reject unclassified files

A new screen in `src/screens` can bypass a rule scoped to `src/ui` while the
old screen and its tests stay in place. If the team has agreed on a complete
set of folders under `src`, reuse the same selectors for that layout and for
the import rules. This example has three folders.

```ts
import { defineProject, defineRules, files, imports } from "bretelles";

const ui = files({ under: "src/ui" });
const services = files({ under: "src/services" });
const database = files({ under: "src/database" });

export const rules = defineRules({
  "layout/unclassified": {
    kind: "forbid-file",
    from: files({ under: "src", except: [ui, services, database] }),
    message: "Move this file into an existing layer or declare its folder in the team's selectors.",
  },
  "ui/no-database": {
    kind: "forbid-reachable-import",
    from: ui,
    target: imports({ to: database }),
    traversal: "runtime",
    message: "Use the injected orders client.",
  },
});

export default defineProject({ rules: [rules] });
```

Run `bretelles check` after a move. An unclassified file gets `restricted_file`
at line 1 even when it imports nothing. To accept `src/screens` as UI, change
`ui` to `files({ under: ["src/ui", "src/screens"] })`. The same change brings
the screen under `ui/no-database`. Adding a bare exception would leave it
unprotected. Keep a test of the folder decision in `policy.test.ts`.

```ts
import { testRule } from "bretelles/testing";
import project, { rules } from "./bretelles.config.ts";

const file = "src/unassigned/orders.ts";
testRule(rules, {
  project,
  id: "layout/unclassified",
  valid: [{ "src/ui/orders.ts": "" }],
  invalid: [{ files: { [file]: "" }, at: [{ file, line: 1 }] }],
});
```

This covers scanned implementation files under `src`. It cannot infer that
a file in an approved folder such as `src/services` actually renders a screen.
Keep a test of the real screen's use of the injected client.

### Verify how an import resolves

Run `bretelles check --trace-imports --json src/ui/orders.ts`. Look for
`specifier` and `target` first. The nearest `tsconfig.json` or `jsconfig.json`
is listed as `tsconfig`. Its absence means default compiler options.
An app config referenced by the root config can supply different aliases.
Share the mapping with `extends` and verify the actual target with `testLayout`.
TypeScript may resolve an explicit `./client.js` to `./client.ts` even when
both exist. Protect the directory if either implementation would be forbidden.

For Node loaders, prefer `const load = createRequire(import.meta.url)` with
`createRequire` imported from `node:module`. Bretelles follows local `const`
aliases such as `const read = load` and CommonJS factory bindings such as
`const { createRequire } = require("node:module")`. Calls to these loaders,
unshadowed `module.require` and `require` in `.cjs` or `.cts` use Node resolution
without TypeScript `paths`. Project imports keep the project's mappings.
A literal `new URL("./base/package.json",
import.meta.url)` changes the lookup directory. Node filenames, absolute paths
and file URLs are supported. A mutable loader or an unknown base leaves the
target unresolved unless the specifier is a builtin.

For `resolution: "external"`, inspect `external.status`. It distinguishes a
builtin, an unresolved name, a declaration alone and a resolved dependency.
With `"imports": { "#db": "pg" }`, a runtime import can show `specifier: "#db"`,
`external.package: "pg"` and `external.declarationPackage: "@types/pg"`.

| What the team wants to restrict | Selector |
| --- | --- |
| Written name and its subpaths, regardless of installation | `imports({ packages: ["pg"] })` |
| Exact installed package, including aliases and exported subpaths | `imports({ resolvedPackages: ["pg"] })` |
| Either form, including literal imports before installation | `imports({ anyOf: [{ packages: ["pg"] }, { resolvedPackages: ["pg"] }] })` |
| A local module reached via an alias or workspace export | `imports({ to: files({ under: "packages/data" }) })` |
| Node builtins, including `fs` and `node:fs/promises` | `imports({ builtin: true })` |

`resolvedPackages` needs a package ID for the requested phase. Runtime checks
require an implementation. A type-only import can resolve to the declaration
package itself, such as `@types/pg`. List that name too when it matters.
When inline types and values come from different packages, the trace shows
both edges. For example, `import { type Client } from "pg"` can reach `pg`
at runtime and `@types/pg` for types. Use `traversal: "all"` to check both
destinations along a path. A direct whole-import rule matching both edges
reports the statement once. With `resolvedPackages` the ratchet records each
matched package and phase, so adding a type provider or redirecting the
same alias to another restricted package is a regression.

`testLayout` accepts `tsconfig` and `external` in expected imports. For example,
add `external: { status: "resolved", package: "pg" }` and include the package
in the fixture. The assertion checks only the requested provenance fields.

### Restrict a dependency path

The direct rule above allows `UI → service → database`. If a browser bundle
must never depend on the database, replace that rule with this one. The service
can still read the database when used from the main process.

```ts
import { defineProject, defineRules, files, imports } from "bretelles";

export default defineProject({
  rules: [
    defineRules({
      "ui/no-database": {
        kind: "forbid-reachable-import",
        from: files({ under: "src/ui" }),
        target: imports({ to: files({ under: "src/database" }) }),
        traversal: "runtime",
        message: "Use the injected orders client.",
      },
    }),
  ],
});
```

- `from` selects the origins. Traversal follows the project's existing graph,
  including direct imports, barrels, literal dynamic imports and workspace exports.
  Wiring exceptions do not cut paths. External imports are leaves. For example,
  use `target: imports({ packages: ["pg"] })` to include `pg` and its subpaths.
  When TypeScript identifies the installed package and entry, aliases of that
  entry share a destination such as `pg/esm/index.mjs`. Builtins use `node:`.
  Other external names retain the specifier. Each step retains the written name.
- Choose `"runtime"` to skip type-only edges at every step. Inline type specifiers
  can leave a side effect. Choose `"all"` to include types and mixed paths.
  A module path proves neither execution nor use of a particular member.
- `target` sees the **last import**. Its `from`, phase and exceptions apply to
  that edge. Exempting one final import leaves other paths eligible. Use a
  text message and put any terminal phase in `imports(...)`. A string target
  matches the written specifier or resolved project path. Unresolved local
  imports and computed loads keep their existing diagnostics or reviews.
- Each rule reports one shortest path per origin and destination. Ties use
  target path, position, phase and specifier in that order. A file filter shows
  the finding only for files on the chosen route. Run the full check in CI.
  In JSON, `steps[i]` describes the import from `route[i]` to `route[i + 1]`.
  The location points to the first hop. A baseline tracks the rule, origin,
  destination, external status and traversal even if the intermediate changes.

Try a service import in the real screen. For an edit in the service, set
`origin` to the screen in the expected finding. Use `external: true` for a
package destination. Use the same finding with `repair` to prove a fix.

```ts
import { testAdoption } from "bretelles/testing";
import project from "./bretelles.config.ts";

testAdoption(project, {
  name: "The screen cannot bring in the database through the service",
  cases: [{
    file: "src/ui/orders.ts",
    append: 'import "../services/orders.public.ts";',
    expect: {
      reject: {
        code: "restricted_path",
        ruleId: "ui/no-database",
        target: "src/database/client.public.ts",
        traversal: "runtime",
      },
    },
  }],
});
```

### Keep a capability in an adapter

The transport can call `ipcRenderer.invoke`. The renderer should import
`list()` from the transport. Add this rule alongside `electronIpc()` to catch
`export { ipcRenderer as bridge } from "electron"` even after a rename.

```ts
import { defineProject, defineRules, files, imports } from "bretelles";
import { electronIpc } from "bretelles/presets";

const transport = "src/desktop/transport.ts";
export default defineProject({
  presets: [electronIpc({ under: "src/desktop", ipcRenderer: [transport] })],
  rules: [
    defineRules({
      "desktop/no-raw-ipc": {
        kind: "forbid-import",
        from: files({ only: [transport] }),
        target: imports({ packages: ["electron"], forwards: ["ipcRenderer"] }),
        message: "Expose list() from the transport. Keep raw IPC inside it.",
      },
    }),
  ],
});
```

`forwards` checks original runtime names on the import. The trace lists
`forwarded` values. A wildcard or escaping namespace can expose any member.
Use `forwards: true` for any direct value from the target, for example
`imports({ to: "src/features/orders/sql.ts", forwards: true })` to catch
`export const api = { query }` in an entry. Named re-exports, `export import`,
namespace destructuring and direct properties of exported object literals
are covered. A property key can be a string held in a `const`. Bretelles
also follows an object through local `const` aliases such as
`const stored = { query }; export const api = stored;` when it can verify
that the object is used only for aliases and exports.
The check stops at calls and projections. It does not track arbitrary value
flow through functions, mutations, spreads or nested objects. Test the API
seen by the real caller separately.

### Test a public result

Suppose `list()` reads a private SQL row with `id` and `dbRevision`. Consumers
should see only `id`. Keep two assertions in the project's normal check.
Use a fixture with a deterministic result for the caller test.

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { testDeclarations } from "bretelles/testing";
import { list } from "./src/features/orders/list.public.ts";

testDeclarations({
  entries: ["src/features/orders/list.public.ts"],
  allowFiles: [],
});

test("the public response contains only the order ID", () => {
  assert.deepEqual(list(), { id: "a" });
});
```

`testDeclarations` checks the declarations emitted in memory. `allowFiles`
lists additional project-relative source files that may appear anywhere in
the public declaration graph. Use `[]` for the selected entries alone.
With `allowFiles`, each emitted entry must also typecheck independently.
A global type introduced only by a private source or another entry can
break the published contract even when the source compiles. Omit `allowFiles`
to check only external dependencies against `allowPackages`. An inferred
`Row` reference can expose the private SQL file. An explicit return type can
hide that reference while still returning the extra field at runtime. Project
the result with `return { id: query().id }` to satisfy both checks.

### Test import priority without writing a baseline

The strict check explains one import with the first matching rule. The
ratchet can track separate bindings when member rules come first. A broad
restriction can stop that search. Use `--explain` to see declaration order
and `baselineUnit`, then test a change to an already restricted import.

```ts
import { defineProject, defineRules } from "bretelles";

const target = "electron";
export default defineProject({
  rules: [
    defineRules("forbid-import", {
      "app/shell": { target, members: ["shell"], message: "Use the shell client." },
      "app/ipc": { target, members: ["ipcRenderer"], message: "Call the transport." },
      "app/platform": { target, message: "Use a host API." },
    }),
  ],
});
```

Keep the following test beside the config. Both versions already fail the
strict check. The assertion asks whether the **new** capability is visible.
Moving `app/platform` to the front makes it track the whole statement. It
then counts as the same debt after the edit, and this test fails.

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareBaseline } from "bretelles/adoption";
import { createFixture } from "bretelles/testing";
import project from "./bretelles.config.ts";

function scan(names: string) {
  using app = createFixture({
    files: { "src/renderer.ts": `import { ${names} } from "electron";` },
  });
  return project.discover({ root: app.root });
}

test("a known shell import cannot gain raw IPC", () => {
  const { baseline } = scan("shell");
  const current = scan("shell, ipcRenderer");
  const { added } = compareBaseline({ baseline, current });
  assert.deepEqual(added.map(({ entry }) => "ruleId" in entry && entry.ruleId), ["app/ipc"]);
});
```

## Adopting a preset

1. Compare the old and new configs on the same clean sources with
   `bretelles check --json`. Keep project-specific rules and reviewed exceptions.
2. Verify each protected boundary with a working caller and one forbidden
   edit. Check the expected diagnostic and restore the caller.
3. Keep the normal check blocking. If a team adopts gradually, record only
   reviewed debt and use the [CI ratchet](README.md#run-in-ci).

Static checks cannot choose who owns a decision, establish a workflow's
correct transitions, or prove that a port works. Keep these decisions in
the project guide and test their observable effects.
