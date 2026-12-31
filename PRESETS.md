# Headless features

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

## What the starter checks

- **Inside `under`**, `headlessFeatures()` rejects JSX and direct imports
  from React, React DOM, Electron and `@xstate/react`, including type imports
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
- **Workflows** are opt-in through `workflows({ under })`, included by
  `init --headless`. A `workflow.public.ts` file marks its owner. Move direct
  network calls and timers in that owner behind injected ports. Keep direct
  XState imports out of **all** public entries under these roots, even
  without a marker. Change `marker` for another filename. Add
  `publicUnder` to check more public APIs. Set `dependencies: []` for a closed
  workflow that imports only its own files and external `xstate`, or list
  extra packages and workspace exports. Omitting `dependencies` leaves
  imports open to the other checks.
- **React hosts** get `react()` with `--react`. Use named React imports and
  handle work in events, loaders or subscriptions. For a necessary external
  binding, narrow `react({ from: files({ except: ["src/clock/binding.ts"] }) })`
  to the reviewed adapter and test its cleanup.

The starter adds `under` to its feature roots. A full `layout` controls
ownership itself. Declare matching roots there and set `publicEntries` to
`"public-only"` or a selector that narrows it. Check `--explain` for
one public entry and its closest private sibling. A path filter limits
reported findings while the checker still builds the full graph.

## Isolate local host code

Import checks on packages cannot identify every local UI helper. Specify
which directories are hosts and which are shared. Each host can use shared
operations. Shared code cannot import a host, and hosts cannot import one
another. Keep the roots disjoint. Only listed scopes participate.

```ts
import { defineProject } from "bretelles";
import { headlessFeatures, hosts, react, workflows } from "bretelles/presets";

const under = "src/features";
export default defineProject({
  presets: [
    headlessFeatures({ under }),
    workflows({ under }),
    react(),
    hosts({
      features: { under, shared: true },
      renderer: { under: "src/renderer", packages: ["react", "react-dom"] },
      cli: { under: "src/cli" },
    }),
  ],
});
```

Keep the orders example green. Then import a renderer module from the
CLI and expect `hosts/renderer`. Move the shared decision into the feature.

## Compare a preset with its rules

Suppose `operationsFor` binds a feature to a runtime. Each declaration
belongs in an `operations.public.ts` file. A registry must import the
declaration at runtime. Express both constraints once with the preset.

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
        message: "Load the operation declaration with a runtime import in src/composition/operations.ts.",
      },
    }),
  ],
});
```

An `import type` in the registry fails the registration check. For a local
binding with aliases, use `moduleRef("src/runtime/bind.public.ts", "@shop/operations")`
from `bretelles` as `target`. Set `when: "registry-exists"` only when a
checkout can legitimately omit the registry. The check proves an import
exists. Exercise the registered handler through a real caller as well.

## Add layers only where they exist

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

## Verify a portable module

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
