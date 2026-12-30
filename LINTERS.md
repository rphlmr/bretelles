# Linter adapters

Choose a linter already installed in the consuming project. Each adapter accepts a map keyed by
rule name and an optional second argument for execution flags. The native linter reads its config,
selects files, detects problems and sets severity. Give Bretelles one `guideline` per annotated rule.
The terminal separates the native diagnostic from the project instruction, which takes precedence.
JSON keeps the native `message`, the project `guideline` and the raw diagnostic in `original`.
Rules without guidance pass through. The native CLI and editor output stay unchanged.

For Oxlint alone, use `linters: [oxlint(configured)]` with the [configuration below](#oxlint).
Add `eslint(guidelines)` for rules handled by ESLint. Keep plugins in their linter's native configuration.

`defineBretelles` requires at least one linter. A project with only custom rules can
[register them as a native plugin](./PLUGINS.md) and call the adapter with no arguments.

## Register a plugin once

Register the result of `definePlugin` where the linter already loads its plugins.
The linter controls activation, severity and overrides.

| Adapter | Native registration | ID in `bretelles rules` |
| --- | --- | --- |
| `oxlint()` | `jsPlugins: ["./lint/shop.ts"]` | `oxlint/shop/routes` |
| `eslint()` | `plugins: { store: shop }` in flat config | `eslint/store/routes` |
| `bun()` | `plugins = ["./lint/shop.ts"]` under `[lint]` in `bunfig.toml` | `bun/shop/routes` |

`bretelles rules` reads the native config in the calling directory, including Oxlint
overrides and extended configs, ESLint flat config entries and Bun's selected flavor.
Register a plugin here if agents should see its guidelines before choosing files.
`check` and `discover` also look for nested configs, respecting native directory
ignores and Oxlint's `disableNestedConfig`. Importing a plugin alone contributes nothing. Bretelles uses the registered
alias when one is present. For built-ins, third-party rules or a project-specific
override, pass a guideline map as the first argument. An explicit guideline wins.

Keep config and plugin imports free of side effects. Discovery loads these modules
before linting, including for `bretelles rules`. It never calls a visitor or builds an
index just to list guidelines.

### Look up one file

```sh
npx --no-install bretelles rules --file src/views/cart.ts --json
npx --no-install bretelles rules oxlint/shop/routes --file src/views/cart.ts
npx --no-install bretelles discover src/views --json
```

`rules --file` takes one existing checkout-relative file. It asks the native host about
the file without running visitors or building a project index. A file ignored by every
configured adapter fails the lookup. The unfiltered `rules` command stays a root catalog.
It can list guidance even when the plugins require incompatible source selections.
Use `check` to validate the shared index and review policy.

The terminal shows active and uncertain rules first. To include disabled rules, use
`bretelles rules --file <path> --details` or request a specific rule by ID.
`--json` and `discover` always include disabled entries.

An explicit path follows the host's own lookup. ESLint can load a child config for
a file in a directory that `eslint .` skips. Oxlint and Bun in Oxlint mode can accept
an explicit file under a Git ignore while still enforcing native `ignorePatterns`.
Selecting that file keeps its ignored siblings out of automatic searches for callers.
The [source selection](./PROJECT.md#check-a-path) still determines which files participate
in the index. A targeted `discover` covers the requested files and any callers that
actually report a related violation.

Run Bretelles from the workspace root if a package inherits lint settings from there.
To run it from the package, add a local config that imports the shared one. Bretelles
stops before the linter implicitly loads a config above the checkout. ESLint can use
a closer flat config when every targeted path is covered. Oxlint and Bun can load an
ancestor while listing files, even for a path with a nested config.

In JSON, `rules` contains the ID in `name`, the `guideline` and, for a targeted lookup or
`discover`, a `status`.

| Status | Meaning |
| --- | --- |
| `enabled` | At least one inspected file enables this rule. `severity` is `error` or `warning` when known and uniform. |
| `disabled` | The rule is off throughout the inspected selection. |
| `unknown` | The host's settings are inconclusive. Run `check` to see actual findings. |

`review: true` marks a known warning routed to `reviews`. The terminal prints
`[warning · review]`. This field is absent from the root catalog and when severity
is mixed or uncertain. Use `check --json` for the actual result and exit status.

`configFile` identifies the selected native config when unique. A preset or a base config
may supply the actual setting. The reporting file selects its plugin's guideline,
including for an incoming import. Explicit adapter guidelines in the calling directory
take precedence across the checkout, even when a nested config changes the severity.
ESLint also resolves aliases in separate file groups of a single flat config. Bun
cannot always identify the plugin behind a reused alias. When the guidelines conflict,
use distinct aliases or set an explicit guideline for the shared ID.

File lookup describes configuration before inline directives. ESLint resolves its flat
config per file. Oxlint exposes ordered overrides. A match in `excludeFiles` skips
that override and preserves the previous setting. Bretelles applies common file globs
like `**/*.{js,ts}`. When a pattern such as `{src/**,packages/**}` could change the
answer and the native match is uncertain, it reports `unknown`. Bun can omit JS plugin settings
from its printed config, so Bretelles also reads registered settings. For a multi-file
Bun run, `discover` avoids a separate process for each file. A native finding always
confirms activation. The root catalog makes no claim about activation.

Run `bretelles discover` when setting up CI. A rule such as
`typescript/no-floating-promises` needs type information. With Oxlint, enable
`options.typeAware: true` in the root config and install the backend required by
your Oxlint version. A separate `oxlint --type-aware` invocation only affects that run.
For TypeScript guidelines, Bretelles consults the installed Oxlint rule metadata or
Bun's `--doctor` output once per inspection. If the host confirms that type information
is missing, `rules --file` and `discover` mark the rule as disabled. If a scope contains
both active and skipped files, check each file before assuming a common severity.

## Oxlint

We recommend `oxlint.config.ts` for completion and shared configuration.
`configureRules` from `bretelles/oxlint` splits each annotated entry into a native setting
and a guideline. A plain setting passes through unchanged. Options are typed by the
project's installed Oxlint package.

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { configureRules, oxlint } from "bretelles/oxlint";

const configured = configureRules({
  "max-params": {
    rule: ["error", { max: 2 }],
    guideline: "Pass one object with named properties and update all call sites.",
  },
  "no-alert": "off",
});

export default defineConfig({ rules: configured.rules });
export const bretelles = defineBretelles({
  linters: [oxlint(configured, { denyWarnings: true })],
});
```

Bretelles reads the named `bretelles` export from `oxlint.config.ts` or `oxlint.config.mts` in the directory where you
run the CLI. A standalone `bretelles.config.ts` or `bretelles.config.mts` takes precedence
through its default export. Keep one standalone file. Choose `.mts` in CommonJS projects
to use the same ESM imports without changing the project's module type.
This selects the Bretelles settings. The Oxlint adapter still reads its native config
to discover plugins. `--root` changes the scan target and leaves this lookup in the
calling directory.

Oxlint reads the default export directly, including `extends`, `jsPlugins` and `overrides`.
Keep relative plugin paths in the root config. You can spread `configured.rules` into an override.
For different instructions under the same ID, register plugins with their own
guidelines in each package and omit that ID from the root adapter's guidance.
Nested `bretelles` exports apply when running from those packages.

### Package names and aliases

The keys in `plugin.rules` and `plugin.guidelines` are local, such as `"no-retry"`.
Use the configured ID in `review` and `reviewWarnings`.
Oxlint shortens `@acme/eslint-plugin-guard` to `@acme/guard`. An explicit alias
replaces that namespace. ESLint always uses the flat config key.

For built-ins, Oxlint accepts both `react/rules-of-hooks` and `react-hooks/rules-of-hooks`.
Pick one spelling per `configureRules` call. Bretelles uses that spelling in `rules --file`,
guidelines and guided findings, and keeps Oxlint's report code in `original.code`.
You can change severity in a separate override. ESLint plugin aliases remain independent.

```ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { configureRules, oxlint } from "bretelles/oxlint";
import guard from "@acme/eslint-plugin-guard";

const name = "policy";
const configured = configureRules(
  { "policy/no-raw-db": "off" },
  { plugins: [{ name, plugin: guard }], defaultSeverity: "error", review: ["policy/no-retry"] },
);
export default defineConfig({
  jsPlugins: [{ name, specifier: "@acme/eslint-plugin-guard" }],
  rules: configured.rules,
});
export const bretelles = defineBretelles({ linters: [oxlint(configured)] });
```

The CLI ID for this review is `oxlint/policy/no-retry`. Each plugin needs a distinct
namespace. A misspelled rule under a registered namespace fails configuration.
Oxlint checks other namespaces, including third-party plugins.

### Annotate an existing config

Keep an existing `.oxlintrc.json` or TypeScript config intact by providing the rule IDs
directly. This also works for rules enabled by a category or a third-party preset.

```ts
// bretelles.config.ts
import { defineBretelles } from "bretelles";
import { oxlint } from "bretelles/oxlint";

export default defineBretelles({
  linters: [
    oxlint({
      "max-params": { guideline: "Pass one object with named properties and update all call sites." },
      "no-debugger": { guideline: "Remove the breakpoint before committing." },
    }),
  ],
});
```

`bretelles rules oxlint/max-params` shows the instruction before a violation. On a three-parameter
function, `bretelles check` shows the native count and limit followed by the same instruction.
To match an existing CI command, pass `{ denyWarnings: true, disableNestedConfig: true }`
as the second argument.

For a quick check of a single file, `oxlint --format=agent src/cart.ts` prints the
native rule IDs and messages, including plugin diagnostics. `bretelles check src/cart.ts`
uses Oxlint's JSON report to attach guidelines, separate reviews and, with a shared
index, include [related findings](./PROJECT.md#check-a-path) from other files.

Completion comes from the installed Oxlint types. This includes potentially inactive rules.
Third-party plugin names are accepted. To include locally declared plugin keys and narrow hints
using literal settings, optionally supply just the **type** of the native config.

```ts
import type native from "./oxlint.config.ts";
import { oxlint } from "bretelles/oxlint";

const lint = oxlint<typeof native>({
  "max-params": { guideline: "Pass one object with named properties." },
});
```

No generated types or synchronization step is needed. Category defaults and overrides are
resolved by Oxlint. For guidance with no matching diagnostic, a plain check can call
`oxlint --print-config` once, including the nested config flag if set. File lookup and
discovery can inspect several configs when different packages own the reporting files.

## ESLint and Bun

Use the same map with the corresponding import. Put the chosen adapter in `linters`.

```ts
import { eslint } from "bretelles/eslint";
import { bun } from "bretelles/bun";

const flat = eslint({ "max-params": { guideline: "Pass one object with named properties." } });
const runtime = bun({ "no-console": { guideline: "Use the request logger." } });
```

- ESLint reads its flat config. On ESLint 10.17, `{ nativeTypeScript: true }` passes
  `--flag unstable_native_nodejs_ts_config` to use Node's native TypeScript loader.
  A shared package can export the flat config and a named `eslint()` adapter together.
  Re-export the config from `eslint.config.mjs` and import the adapter in `bretelles.config.ts`.
- Bun 1.5+ honors `{ flavor: "eslint" }` or `{ flavor: "oxlint" }` first, then
  `[lint].flavor` in `bunfig.toml`. Auto mode prefers Oxlint, including a parent
  config ahead of a local ESLint config. Select ESLint explicitly in that case.
  Use ESLint flat config with Bun. Legacy `.eslintrc` and `package.json#eslintConfig`
  can inherit executable settings outside the checkout. A local `bunfig.toml` bounds
  inherited Bun lint settings. In Oxlint mode `[lint.rules]` applies after native
  overrides. Bretelles passes `--no-script` to avoid
  running a package script named `lint`. The Bretelles CLI still requires Node.js 26 LTS on `PATH`
  when launched by `bun run`.

## Split targeted checks between linters

Set `files` on each adapter that owns part of a targeted check.
Use nonempty, positive POSIX globs relative to the checkout.

```ts
// bretelles.config.ts
import { defineBretelles } from "bretelles";
import { eslint } from "bretelles/eslint";
import { oxlint } from "bretelles/oxlint";

export default defineBretelles({
  linters: [
    eslint({}, { files: ["**/*.js", "**/*.jsx"] }),
    oxlint({}, { files: ["**/*.ts", "**/*.tsx"] }),
  ],
});
```

For `check src/server/db.ts`, Oxlint checks the target. An ESLint rule can still
report a forbidden import from `src/views/cart.js` through the shared project index.
The host skips a pass when it has no candidates. Every requested file, or at least one
descendant per requested directory, must be checked directly by a host. Related
reporters do not satisfy that requirement. This applies even with `strict: false`.

An adapter without `files` keeps responsibility for the whole request. For a full
`bretelles check` without paths, each host uses its own native file selection.

## Component formats

JavaScript and TypeScript work by default. Add the [format builders](./README.md#check-vue-svelte-and-astro-files)
to `defineBretelles` for components. Each compiler is an optional peer loaded when
Bretelles reads a matching file. Install the peers in the project that installs Bretelles.

| File | Builder | Compiler | ESLint setup for script and template checks |
| --- | --- | --- | --- |
| `.vue` | `vue()` | `@vue/compiler-dom` | `eslint-plugin-vue` flat base with `vue-eslint-parser` |
| `.svelte` | `svelte()` | `svelte` | `eslint-plugin-svelte` base |
| `.astro` | `astro()` | `@astrojs/compiler-rs` | `eslint-plugin-astro` base including its client script processor |

Use the framework's TypeScript parser settings for TypeScript scripts. Keep rule
registration and severity in the native config. For example, an existing Oxlint
project with Vue scripts can share its selection with direct lint and editor runs.

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { vue } from "bretelles/formats";
import { oxlint } from "bretelles/oxlint";

export const bretelles = defineBretelles({
  formats: [vue()],
  sources: { include: ["src/**"] },
  linters: [oxlint()],
});

export default defineConfig({
  settings: bretelles.settings,
  jsPlugins: ["./lint/shop.ts"],
  rules: { "shop/view-database": "error" },
});
```

In ESLint flat config, put `{ settings: bretelles.settings }` in a shared entry
that also applies to virtual scripts. Keep other settings with
`settings: { ...existing, ...bretelles.settings }`. Use the same selection throughout
a lint session. Direct runs use these settings for indexed rules. The Bretelles CLI
and `runLint` also check the host's coverage and enforce strict mode.

For an Astro app, combine the [project config](./README.md#check-vue-svelte-and-astro-files)
and [shop plugin](./PLUGINS.md#check-a-component-import) with the framework preset.

```ts
// eslint.config.mjs
import astro from "eslint-plugin-astro";
import ts from "@typescript-eslint/parser";
import project from "./bretelles.config.ts";
import shop from "./lint/shop.ts";

export default [
  ...astro.configs.base,
  { settings: project.settings },
  { files: ["**/*.ts"], languageOptions: { parser: ts } },
  {
    files: ["**/*.astro", "**/*.astro/*.ts", "**/*.astro/*.js"],
    plugins: { shop },
    rules: { "shop/no-client-db": "error" },
  },
];
```

Run `bretelles check src/server/db.ts`. An import from a client script
triggers `shop/no-client-db` at the import in the component. The same import
in frontmatter is allowed.

**Choose a host that visits the import.** Oxlint and Bun's Oxlint flavor visit
embedded scripts. A template expression or an external `<script src>` can introduce
an import outside those scripts. To enforce indexed import rules there, use the
framework's ESLint setup. For an active rule, a missing or ambiguous native visit
stops `check` with exit code 2 and identifies the file. This also applies with `strict: false`.
An inline setting that prevents an import rule from running can leave the visit
unverifiable. Put that exception in a native override.
For a split setup, scope native activation as well as [targeted routing](#split-targeted-checks-between-linters).

Astro's processor gives client scripts their own ESLint settings. Match
`**/*.astro/*.ts` or `**/*.astro/*.js` for those scripts and `**/*.astro` for
the physical document. `rules --file` describes the physical file. Use `check`
to exercise its virtual scripts. For example, a rule registered on `**/*.astro/*.ts`
can block an import from a client script while leaving the frontmatter alone.
With ESLint, `bretelles check` and `discover` look up the plugin's guideline at
the actual virtual path. Diagnostics and the list of checked files use the
physical path. A fatal parser error in a required client script also blocks a
check of its dependency.

To confirm which processor handles client scripts, Bretelles resolves
`eslint-plugin-astro` from the project's lint config. A wrapper that replaces
the processor must preserve the native visits and positions. In Bun's ESLint
flavor, give overlapping custom processors distinct names so the resolved
config identifies the active one.

In strict mode, Bretelles also compares reports from indexed import rules
to the diagnostics returned by ESLint processors. A leading BOM counts as
zero columns. Bretelles corrects the first-line offset for verified Astro
client scripts. Use LF or CRLF for client scripts, as the processor can
remap other line separators inconsistently.
An unexplained change, duplicate or missing report stops the check. A
processor may return a warning only when the rule is configured as a warning
for the file or virtual script that reported it. With
`strict: false`, the host controls filtering after the visit and can disable
a virtual client rule with an inline directive.

## Strict mode

`bretelles check` and `runLint` reject inline lint configuration by default. Keep
exceptions in the project config. For example, allow console output in a seed script
by adding this entry to the ESLint config array.

```ts
{ files: ["scripts/seed.ts"], rules: { "no-console": "off" } }
```

In the Oxlint config, put the same entry in `overrides`.

```ts
overrides: [
  { files: ["scripts/seed.ts"], rules: { "no-console": "off" } },
]
```

The policy covers checked JavaScript, TypeScript and configured component files, including tests. It rejects
`eslint-disable`, `oxlint-disable`, their line variants and the corresponding `enable`
directives. It also rejects `/* eslint ... */` settings, including activations, options
and severity changes, and `eslint-env`, `global`, `globals` and `exported` block comments.
Strings, JSX text, formatting instructions and ordinary comments stay untouched.

ESLint and Bun run with `--no-inline-config` in strict mode. Standalone Oxlint and
framework processors can still hide a diagnostic behind a directive. Bretelles
checks the original comments independently, including HTML disable and enable
comments in configured components. Ordinary text in markup, strings and JSON
scripts stays untouched. For other file formats the native host owns this policy.

Suppose `src/views/cart.js` imports `src/server/db.ts` directly. If ESLint forbids
that import, `check src/server/db.ts` flags `/* eslint policy/no-raw-db: 0 */` in
`cart.js` along with the violation. If the project exempts that view, checking
`db.ts` stays green. Checking `cart.js` directly still rejects the comment.

Outside the requested paths, only directives understood by the reporting linter
can target an incoming violation. For example, Oxlint's root option
`respectEslintDisableDirectives: false` makes it ignore `eslint-disable` and
`eslint-enable`. Its own `oxlint-disable` directives still take effect.

When a native error already reports a directive, Bretelles supplies the missing guidance.
Otherwise it reports `bretelles/no-inline-config`. The CLI includes these in `issues`.
The testing SDK keeps native `findings` and additional `directives` separate.
Both affect `failed`. An unrelated `no-warning-comments` finding keeps its own message.

Use `defineBretelles({ strict: false, linters: [lint] })` to rely on the native policy alone.
Use `runLint(lint, { strict: false, files, dependencies })` for the same choice in a test.
This leaves all rules activated in the native config in force. Direct `linter.run` calls
return a native report unless you pass `strict: true`.

Strict mode reuses indexed comments when available. It reads candidate files from the
native selection and parses only candidates with directive text. ESLint includes paths
in its JSON report. Oxlint and Bun's Oxlint format use a file listing command without
a second lint pass. Bretelles rejects a partial file list.

## How checks run

- Each adapter runs one lint pass from the trusted checkout. Set `denyWarnings: true` in the
  second argument to fail on native lint warnings.
- `bretelles rules` lists guidance declared by the project. Run `bretelles discover` to verify activation.
  A stale manual annotation can produce a non-blocking configuration warning even with `denyWarnings`.
  Rules left off in a shared plugin do not produce these warnings.
  Empty guidelines, conflicting annotations and missing linters fail the check.
- ESLint resolves plugin registrations for the files reporting guided diagnostics.
  Bun checks its Oxlint config or the settings for a single file in ESLint format.
  A diagnostic always confirms activation.
- `bretelles check --json` separates optional `configWarnings` from native `warnings`,
  blocking `issues` and `reviews`. `bretelles discover` shows the same results
  and lists guided rules without failing on violations. Invalid input still exits with code 2.
- Run lint commands in the trusted checkout. Use `bretelles explain --root <path>`
  or `bretelles --trace-imports --root <path>` to inspect another source tree without linting.
- A scoped command passes the requested paths directly to the host unless a registered
  plugin declares `sources`. With a [project index](./PROJECT.md#check-a-path), Bretelles
  includes files that can report an incoming violation. The host applies overrides at
  the diagnostic's original location. Unrelated findings outside the requested paths
  do not count toward the warning limit.
- Git and native file listings are read in blocks. Bretelles stores large command
  outputs in private temporary files and removes them after use. Individual lint
  reports and plugin catalogs are limited to 256 MiB. Narrow the checked scope or
  reduce the plugin catalog if the command reports that limit. An oversized list
  of possible callers falls back to native discovery before linting.

### Write a custom adapter

Implement `Linter` from `bretelles`. A static adapter can supply `name`, `guidance`
and a synchronous `run` function. Use `prepare(input)` for project-specific settings.
Its `PrepareInput` includes the trusted `root`, the project's `strict` policy, optional
`sources` and a mode.

| Mode | Work |
| --- | --- |
| `rules` | List guidelines. For a requested `file`, return effective guidance or `undefined` if this adapter does not cover it. |
| `inspect` | Resolve source settings without linting. When `scope` is present, use the same discovery as `check`, including nested configs. When absent, use only the trusted root's settings for a projection. |
| `check`, `discover` | Prepare the adapter for `scope`. An empty array selects the full project. Include effective `guidance` in the report for `discover`. |

Return a prepared `Linter` with `sources` when it needs the shared snapshot.
The built-in adapters use `strict` when deciding which rules need an index. If you
set it in `prepare`, prepare again before changing it. Omit it to choose at `run` time.
Report the total visit count in `checked`, including extra callers.
For every nonempty `scope`, return `checkedFiles` with the checkout-relative paths of
files visited within that scope. A directory request needs the paths of its checked
files. Use `[]` when this adapter covered none of the request. The CLI and `runLint`
validate the combined coverage and reject missing paths or inconsistent counts.
The CLI keeps the list out of the JSON output. Full checks can omit `checkedFiles`
and must visit at least one file across all adapters.

## Keep reviews separate from violations

Some findings need human context. A framework might require a callback with a particular
signature. The [signature plugin](./PLUGINS.md#check-parameter-limits) has separate rules
for internal functions and external signatures. Enable all its rules and request a review
only for external signatures.

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { configureRules, oxlint } from "bretelles/oxlint";
import app from "./lint/app.ts";

const configured = configureRules({}, {
  plugins: [app],
  defaultSeverity: "error",
  review: ["app/external-signature"],
});

export default defineConfig({
  jsPlugins: ["./lint/app.ts"],
  rules: configured.rules,
});
export const bretelles = defineBretelles({
  linters: [oxlint(configured, { denyWarnings: true })],
});
```

With `defaultSeverity`, `plugins: [app, shop]` enables all current and future rules from both plugins.
Register each path in Oxlint's `jsPlugins` under the plugin's own namespace.
`defaultSeverity` sets the default to `error` or `warn`. Each ID in `review` gets `warn`
and its warnings go to review. TypeScript checks the IDs against the listed plugins.
Explicit settings in the first argument override the default severity. To keep the setting
explicit, remove that ID from `review`. Listing the same rule in both places is an error.
Use `reviewWarnings` if an override can turn the explicit setting into a warning.

To use a [shared preset](./PLUGINS.md#publish-a-shared-plugin) as published, set
`rules: recommended()` in the native config. For typed review IDs or local settings,
use `configureRules(recommended(), { plugins: [app, shop] })`. Bretelles validates rule names
in those namespaces and keeps only the settings you supply. Other plugins can still
contribute keys. Use `oxlint(configured, { reviewWarnings })` for explicit settings.
The `review` option requires `defaultSeverity`.

To review additional warnings, pass `reviewWarnings` in the second argument of
`oxlint(configured, flags)`. TypeScript checks those IDs against all of `configured.rules`,
including native rules. For IDs supplied only by a preset or an override, pass a
[guideline map](#annotate-an-existing-config) or use `oxlint({}, flags)` with a registered plugin.

Oxlint determines severity for each file. A warning moves to `reviews` when its ID is
listed and the reporting file has a guideline for that rule. An ordinary warning that
shares an ID with a plugin in another package still counts toward `denyWarnings`.
An ID with no known guideline is a configuration error. `bretelles check --details` and
`bretelles check --json` include all reviews. The ordinary terminal report shows their count.

With `denyWarnings: true` and a review list, Bretelles checks the remaining warnings after the
linter returns. An independent native limit still counts reviews. For example, with
`options.maxWarnings: 1` in Oxlint, one review passes and two fail. In a targeted check,
only warnings on selected paths and related incoming reports count toward that limit.
Bretelles reads inherited Oxlint options and Bun's `[lint]` limits. A failure that
the reported findings and limits cannot explain still fails the check.

When a linter fails without a blocking diagnostic, the terminal shows the reason under
that linter. Read `linters[i].failure` in CLI JSON or `result.failure` from `runLint`.

| `failure.kind` | What to check |
| --- | --- |
| `warning-limit` | Compare `count` with `limit`. When `includesReviews` is true, the native limit counts reviews. Run `check --details` to see them. |
| `native-exit` | The tool returned `exitCode` with diagnostics that do not explain its failure. Run the native command to investigate. |

A tool that fails without returning any diagnostics leaves the check incomplete.
The CLI exits with code 2 and `runLint` throws.
