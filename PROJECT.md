# Share source facts with native plugins

Use the linter's AST for checks that only need the current file. Add a project index when
a rule needs to follow imports, inspect related files or compare declarations with a registry.
[Native plugins](./PLUGINS.md) make the decisions. The index supplies data.

## Use the same selection in the editor and CLI

Set `sources` on an indexed plugin. With `sources: {}`, the CLI and `runLint`
use the checkout's selection or the [defaults](#select-project-sources).
Omit `sources` for local visitors that only need the linter's AST. Direct native
lint commands and editors load the plugin independently. Pass
`settings: bretelles.settings` in the host config to share the project's
`sources` and [component formats](./LINTERS.md#component-formats).
An explicit source selection on a plugin also applies in direct runs.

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
      rule: exportsUsedOnlyBy({ from: "src/**", by: tests, except: "src/index.ts" }),
    },
    "feature-cycle": {
      guideline: "Extract a shared contract or inject the dependency in composition.",
      rule: noCycles({ groupBy: "src/features/*", includeTypes: true }),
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
A nonempty selection constrains the whole index. Declare the selection once in
`defineBretelles({ sources, linters })` and let shared packages opt in with `sources: {}`.
Without a checkout selection, a restrictive plugin cannot silently narrow another
plugin's defaults. Conflicts report the participants and their options.

An installed plugin can mix syntax checks and indexed checks. In strict mode
the adapters can skip the index when the project only activates syntax checks.
With `strict: false`, ESLint can activate an indexed rule in an importer through
a comment. Bretelles keeps the index available unless the config rules this out.

During a [strict targeted check](./LINTERS.md#strict-mode), each importer keeps
its own ignores, overrides and severity. Only directives targeting actual incoming
reports count outside the requested paths. ESLint and Bun ignore inline settings.
For standalone Oxlint, the plugin records the ID and location of incoming reports
that a directive could hide. Bretelles compares these with the native result before
removing the temporary index. Extra importers do not count towards coverage of
the requested paths.

For an independent parser, provide a `project(root)` loader instead of `sources`.
Bretelles still discovers the guidelines and leaves the loader in charge of its data.

### Lint an unsaved editor buffer

A persistent host owns the run boundary. Supply any open buffers through `edits`
and call `reset()` once before the next batch. Keep the edits stable during a run.
This example reuses one ESLint instance and a shared rule group.

```ts
import { resolve } from "node:path";
import { ESLint } from "eslint";
import { readProject } from "bretelles";
import { definePlugin } from "bretelles/plugin";
import { shared } from "@acme/eslint-plugin-guard";

const edits: Record<string, string> = {};
const policy = definePlugin({
  name: "policy",
  rules: shared,
  project: (root) => readProject({ root, edits, include: ["src/**"] }),
});
const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [{ plugins: { policy }, rules: { "policy/no-raw-db": "error" } }],
});

export function lintBuffer(file: string, text: string) {
  edits[file] = text;
  policy.reset();
  return eslint.lintText(text, { filePath: resolve(file) });
}
```

Use checkout-relative paths for existing files and delete an entry when its buffer
closes. Without an overlay, indexed checks see saved files. Without a reset, a
long-lived plugin can reuse stale facts. Each CLI invocation starts a fresh session.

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

In JSON, `index.selected` counts selected implementations, `index.total` counts all
implementations and `index.imports` counts imports from the selected implementations.
`index.importsOnly` reports additional callers when present. Without a shared index,
`index` is `null`. Each `linters[].checked` counts files the native host visited,
including extra reporting files. Direct calls such as `oxlint src/store/private.ts` only run
listeners for native files that Oxlint visits.

If all requested files fall outside the index or are retained only as targets,
Bretelles skips the TypeScript scan and sends the requested paths to the linter.
Selecting an `importsOnly` caller still needs the complete graph. If the linter
skips a requested path in a cross-file check, Bretelles reports an incomplete check.

For a custom `onProject` query, put the actual source location in `at`. When a different
file can trigger the same check, supply its path or location in `related`. Bretelles's graph,
reference and consumer helpers already track the relevant endpoints. Keep the same `at`
for the same violation regardless of the path requested.

## Index component files

Choose formats once per project, alongside `sources`. For a standalone scan pass the
same array to `readProject`. A shared package can keep `sources: {}` in every app.

```ts
import { readProject } from "bretelles";
import { astro, svelte, vue } from "bretelles/formats";

const formats = [vue(), svelte(), astro()];
const project = readProject({ formats, include: ["src/**"] });
const incoming = project.imports({ target: "src/server/db.ts" });
```

Use `runLint(linter, { formats, files, dependencies })` to test the same selection.
An independent `project(root)` loader owns its formats and editor buffers. A
component keeps one physical path for globs, overrides and imports, including
imports from other components. `--trace-imports --json` includes each
[script or template origin](./PARSER.md#component-dependencies).

## Select project sources

The index uses the TypeScript 7 compiler shipped with Bretelles. Legacy options such as
`baseUrl` or `moduleResolution: "node"` can stop the scan even when the app builds with
an older compiler. You can set `sources: { tsconfig: "tsconfig.bretelles.json" }`
to supply compatible settings for the index. Keep the project's resolution mode and
aliases accurate. For example, a bundler project can use `"moduleResolution": "Bundler"`
and `"paths": { "@/*": ["./src/*"] }` without a `baseUrl`.

`rules --file` describes native activation. An enabled rule that reads the index
still needs the relevant files in `sources`. Check `bretelles explain` if an expected
import is missing. Pass related paths to one `check` to share the cost of building the index.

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
| `tsconfig` | One checkout-relative configuration file, such as `"tsconfig.app.json"`. Applies its compiler options to all scanned files. |
| `workspaces` | Override workspace discovery with directory globs, such as `["packages/*", "!packages/examples"]`. Exclusions win. An empty array selects no child workspaces. |

For example, `analyze: ["src/**", "!**/*.test.ts"]` keeps tests as possible import
targets. To inspect what those tests import, use `importsOnly: ["**/*.test.ts"]`
instead. An exclusion from `analyze` takes precedence over `importsOnly`.

With `treatRootAsPackage: false`, `scripts/check.ts` has `workspace: null`. With the
default, it has `workspace: ""` and the root package name participates in resolution.
In both cases `packages/cart/src/index.ts` belongs to the declared `packages/cart` workspace.
By default Bretelles reads `packages` from `pnpm-workspace.yaml` when present, then
falls back to `package.json` workspaces. It never needs to run pnpm.

The root `bretelles.config.ts` or `bretelles.config.mts` is skipped by default. Include it in `importsOnly` to count it
as a caller. The same option works for `oxlint.config.ts`, which otherwise follows normal
source selection. Both configs can still be checked by the linter.

## Inspect data without running the linter

`bretelles explain` lists selected paths, workspace ownership and import counts.
`bretelles --trace-imports` shows import targets and resolution. Both commands describe
the source index. Use `bretelles rules --file <path>` for native activation and severity.
A file ignored by the linter can still be a dependency in the index.

Look at the first line or `index.basis` in JSON.

- `shared` uses the same source selection as `check` for these paths. Bretelles discovers
  nested plugins and may ask the host to list files, without running lint rules. An existing
  file outside that selection gives `selected: 0`. The host can still lint it directly.
- `projection` previews the checkout's source settings or the defaults when no adapter
  requests an index. A plugin with its own project loader can use a different selection.
  Pointing `--root` at another tree always gives a projection. Only the current checkout's
  root configuration supplies settings. Bretelles never loads the other tree's lint config.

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
