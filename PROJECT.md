# Share source facts with native plugins

Use the linter's AST for checks that only need the current file. Add a project index when
a rule needs to follow imports, inspect related files or compare declarations with a registry.
[Native plugins](./PLUGINS.md) make the decisions. The index supplies data.

## Use the same selection in the editor and CLI

Set `sources` on the plugin. With `sources: {}`, Bretelles uses the defaults described
[below](#select-project-sources). Omit `sources` for local visitors that only need
the linter's AST. For a cross-file check, the editor and CLI use the same source selection.

```ts
// lint/shop.ts
import { definePlugin, defineRules, exportsUsedOnlyBy, noCycles } from "bretelles/plugin";

const tests = ["**/*.test.ts", "test/**"];
export default definePlugin({
  name: "shop",
  sources: { include: ["src/**", "test/**"], importsOnly: tests },
  rules: defineRules({
    "test-only-export": {
      guideline: "Move test helpers into test support. Check public callers first.",
      create: exportsUsedOnlyBy({ from: "src/**", by: tests, except: "src/index.ts" }),
    },
    "feature-cycle": {
      guideline: "Extract a shared contract or inject the dependency in composition.",
      create: noCycles({ groupBy: "src/features/*", includeTypes: true }),
    },
  }),
});
```

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { oxlint } from "bretelles/oxlint";

export default defineConfig({
  jsPlugins: ["./lint/shop.ts"],
  rules: {
    "shop/test-only-export": "warn",
    "shop/feature-cycle": "error",
  },
});

export const bretelles = defineBretelles({
  linters: [oxlint({}, { reviewWarnings: ["shop/test-only-export"] })],
});
```

Running `bretelles rules` reads the guidelines without building the index. Running
`bretelles check` launches the linter. The temporary index is removed when the linter exits.
All plugins using the shared index must agree on `sources`, including across adapters.
If you also set `defineBretelles({ sources, linters })` for `explain`, use the same options.
For an independent parser, provide a `project(root)` loader instead of `sources`.
Bretelles still discovers the guidelines and leaves the loader in charge of its data.

## Check a path

```sh
bretelles check src/features/cart
bretelles check test/cart.test.ts --details
bretelles explain src/features/cart --json
bretelles --trace-imports src/features/cart
```

With a shared index, selecting a path narrows the findings while preserving the graph.
For example, if `src/views/cart.ts` imports a private file, selecting the private file
still shows the error on the import in `src/views/cart.ts`. An override that disables
the rule on the view is honored. An override on the private file cannot silence the view.
The same principle applies to severity and priority in `firstMatchingImport`.

Bretelles combines the files that each registered plugin might report on. A registration
rule can include a declaration missing from the registry even when no import connects
them. The index covers the whole project, including modules the linter skips on this pass.

Oxlint and Bun provide native file lists. Bretelles intersects the candidates with those
lists before linting. ESLint filters ignored files itself and returns the checked paths.
All three run a single lint pass. A custom resolver or a rule with unknown
[reporting files](./PLUGINS.md#how-a-targeted-check-applies-overrides) requires full
native discovery. The results still contain only findings on requested paths and
related plugin findings. Without paths, the native linter checks its full selection.

In JSON, `checked` counts selected implementations in the shared index and
`linters[].checked` counts files the native linters visited. Without an index,
`checked` is zero. Direct calls such as `oxlint src/store/private.ts` only run
listeners for native files that Oxlint visits.

If all requested files fall outside the index or are retained only as targets,
Bretelles skips the TypeScript scan and sends the requested paths to the linter.
Selecting an `importsOnly` caller still needs the complete graph. If the linter
skips a requested path in a cross-file check, Bretelles reports an incomplete check.

For a custom `onProject` query, put the actual source location in `at`. When a different
file can trigger the same check, supply its path or location in `related`. Bretelles's graph,
reference and consumer helpers already track the relevant endpoints. Keep the same `at`
for the same violation regardless of the path requested.

## Select project sources

Use arrays of root-relative globs with forward slashes. Matching uses Node's
`path.posix.matchesGlob`. Name hidden directories explicitly, for example `".cache/**"`.
These options control the index. Native lint selection remains in the linter configuration.

| Option | Effect |
| --- | --- |
| `from` | Defaults to tracked and unignored new files in Git, and a directory walk elsewhere. Set `"git"` to require Git or `"filesystem"` to force the walk. |
| `include` | Keep only matching files. Omit to keep all discovered source files. |
| `exclude` | Remove matches from the index, including import targets. Wins over `include`. |
| `analyze` | Keep other files visible as targets while analyzing only matching implementations. A leading `!` excludes a match. With only exclusions, start with all indexed files. |
| `importsOnly` | Index a caller's imports without adding it to the implementation graph. Useful for tests and configuration files. |
| `pathsOnly` | Include matching filenames, even assets, without parsing them. Takes precedence over `importsOnly`. |
| `treatRootAsPackage` | Defaults to `true`. Set to `false` if the root package only manages workspaces. |

For example, `analyze: ["src/**", "!**/*.test.ts"]` keeps tests as possible import
targets. To inspect what those tests import, use `importsOnly: ["**/*.test.ts"]`
instead. An exclusion from `analyze` takes precedence over `importsOnly`.

With `treatRootAsPackage: false`, `scripts/check.ts` has `workspace: null`. With the
default, it has `workspace: ""` and the root package name participates in resolution.
In both cases `packages/cart/src/index.ts` belongs to the declared `packages/cart` workspace.

The root `bretelles.config.ts` is skipped by default. Include it in `importsOnly` to count it
as a caller. The same option works for `oxlint.config.ts`, which otherwise follows normal
source selection. Both configs can still be checked by the linter.

## Inspect data without running the linter

`bretelles explain` lists selected paths, workspace ownership and import counts.
`bretelles --trace-imports` shows import targets and resolution. These commands accept
`--root` for another source tree. The configuration always comes from the current,
trusted directory. Lint commands only run in the current checkout.

```ts
import { readProject } from "bretelles";
import { getConsumers } from "bretelles/plugin";

const project = readProject({ scope: ["src/cart.ts"] });
const callers = getConsumers(project, { file: "src/cart.ts" });
```

`readProject` accepts the source options plus `root`, `files`, `scope`, `signal` and
`edits`. Use `edits` to replace source text for an existing file in memory. An overlay
changes only that snapshot. Native checks inspect files on disk. Use
[`runLint`](./PLUGINS.md#test-a-native-rule) to test a plugin in a disposable checkout.

See [source analysis](./PARSER.md) for resolution details and static limits.
