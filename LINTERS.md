# Linter adapters

Choose a linter already installed in the consuming project. Each adapter accepts a map keyed by
rule name and an optional second argument for execution flags. The native linter reads its config,
selects files, detects problems and sets severity. Give Bretelles one `guideline` per annotated rule.
The terminal separates the native diagnostic from the project instruction, which takes precedence.
JSON keeps the native `message`, the project `guideline` and the raw diagnostic in `original`.
Rules without guidance pass through. The native CLI and editor output stay unchanged.

For Oxlint alone, use `linters: [oxlint(configured)]` with the [configuration below](#oxlint). During a migration, add
`eslint(remainingGuidelines)` for rules still handled by ESLint. Keep plugins in their
linter's native configuration.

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

Bretelles reads the named `bretelles` export from `oxlint.config.ts` in the directory where you
run the CLI. If you also have a `bretelles.config.ts`, its default export takes precedence.
This selects the Bretelles settings. The Oxlint adapter still reads its native config
to discover plugins. `--root` changes the scan target and leaves this lookup in the
calling directory.

Oxlint reads the default export directly, including `extends`, `jsPlugins` and `overrides`.
Keep relative plugin paths in the root config. You can spread `configured.rules` into an override.
Guidelines are keyed by rule ID across the project. Give an ID one instruction that
applies wherever the native rule runs.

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
resolved by Oxlint. For guidance with no matching diagnostic, Bretelles calls `oxlint --print-config`
at most once per check, including the nested config flag if set.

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
- Bun 1.5+ selects the native config, including `bunfig.toml`. If a project has two configs,
  use `{ flavor: "eslint" }` or `{ flavor: "oxlint" }`. Bretelles passes `--no-script` to avoid
  running a package script named `lint`. The Bretelles CLI still requires Node.js 24.24+ on `PATH`
  when launched by `bun run`.

## Strict mode

`bretelles check` and `runLint` reject inline lint suppressions by default. This includes
unused directives and attempts to turn off the rule that reports them. The check runs
on JavaScript and TypeScript sources selected by each configured adapter, including
tests. It ignores string literals, JSX text, formatting directives and ordinary comments.

When a native error already reports a directive, Bretelles supplies the missing guidance.
Otherwise it reports `bretelles/no-lint-disable`. The CLI includes these in `issues`.
The testing SDK keeps native `findings` and additional `suppressions` separate.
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
- `bretelles rules` lists guidance declared by the project. Run `bretelles check` to verify activation.
  A stale annotation can produce a non-blocking configuration warning even with `denyWarnings`.
  Empty guidelines, conflicting annotations and missing linters fail the check.
- ESLint uses one native config loader to check the reported file paths until every annotation
  is accounted for. Bun checks its Oxlint config or the settings for a single file in ESLint format.
  A diagnostic always confirms activation.
- `bretelles check --json` separates optional `configWarnings` from native `warnings`,
  blocking `issues` and non-blocking `reviews`. `bretelles discover` shows the same results
  and lists guided rules without failing on violations. Invalid input still exits with code 2.
- Run lint commands in the trusted checkout. Use `bretelles explain --root <path>`
  or `bretelles --trace-imports --root <path>` to inspect another source tree without linting.
- A scoped command passes the requested paths directly to the host unless a registered
  plugin declares `sources`. With a [project index](./PROJECT.md#check-a-path), Bretelles
  includes files that can report an incoming violation. The host applies overrides at
  the diagnostic's original location. Unrelated findings outside the requested paths
  do not count toward the warning limit.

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

`plugins: [app, shop]` enables all current and future rules from both Bretelles plugins.
Register each path in Oxlint's `jsPlugins` under the plugin's own namespace.
`defaultSeverity` sets the default to `error` or `warn`. Each ID in `review` gets `warn`
and its warnings go to review. TypeScript checks the IDs against the listed plugins.
Explicit settings in the first argument take priority, so you can disable one rule with
`{ "shop/view-database": "off" }`.

To review additional warnings, pass `reviewWarnings` in the second argument of
`oxlint(configured, flags)`. TypeScript checks those IDs against all of `configured.rules`,
including native rules. For IDs supplied only by a preset or an override, pass a
[guideline map](#annotate-an-existing-config) or use `oxlint({}, flags)` with a registered plugin.

Oxlint determines severity for each file. Only warnings with a listed ID move to `reviews`.
After plugin discovery, a missing guideline is a configuration error. `bretelles check --details` and
`bretelles check --json` include all reviews. The ordinary terminal report shows their count.

With `denyWarnings: true` and a review list, Bretelles checks the remaining warnings after the
linter returns. A native error or failing exit status still fails the check. A native warning
limit configured independently may therefore also fail on reviews.
