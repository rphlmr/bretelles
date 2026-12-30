# Bretelles

**Bretelles** (French for “suspenders”, pronounced [`/bʁə.tɛl/`](https://upload.wikimedia.org/wikipedia/commons/transcoded/f/f5/Fr-bretelles.ogg/Fr-bretelles.ogg.mp3), like “bruh-TELL”) gives coding agents your team’s instructions for fixing lint errors.

Your linter can tell an agent that a function takes too many parameters. Your team wants the
agent to pass a single object with named properties and update every caller. Write that
instruction once. The agent can read it before editing and sees it again when the rule fires.

```text
src/cart.ts:1:24 [error] oxlint/max-params
  Native diagnostic (context only)  Function 'addItem' has too many parameters (3). Maximum allowed is 2.
  Project guideline (takes precedence)  Pass one object with named properties and update all callers.
```

Bretelles runs **Oxlint, ESLint or Bun** with the project's own configuration. Your
linter controls which rules run, where they apply and how severe a finding is.

## Install

```sh
npm install -D bretelles
```

Bretelles requires Node.js 26 LTS (`^26.13.0`) and uses the linter installed in your project.
Check your linter's file selection before the first run. For example, add `node_modules/`
to `.gitignore` so Oxlint skips installed packages.

Rules that use a project index also need [TypeScript 7-compatible compiler settings](./PROJECT.md#select-project-sources).
Native rules and syntax-only helpers can run without an index.

## Give a rule a guideline

Use `configureRules` to put the instruction next to the Oxlint setting in `oxlint.config.ts`.

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { configureRules, oxlint } from "bretelles/oxlint";

const configured = configureRules({
  "max-params": {
    rule: ["error", { max: 2 }],
    guideline: "Pass one object with named properties and update all callers.",
  },
  "no-debugger": "error",
});

export default defineConfig({ rules: configured.rules });
export const bretelles = defineBretelles({ linters: [oxlint(configured)] });
```

Oxlint and your editor read the default export. Bretelles reads the named `bretelles` export
from the same file. Passing `configured` to `oxlint()` also gives you completion and type checking
for [`reviewWarnings`](./LINTERS.md#keep-reviews-separate-from-violations).

You can also [annotate existing rules](./LINTERS.md#annotate-an-existing-config) in any
supported linter, including a project using JSON. Bretelles retains native findings even when they have no guideline.
By default, [strict mode](./LINTERS.md#strict-mode) rejects inline lint configuration
in checked JavaScript, TypeScript and configured component files. Scope exceptions to the relevant paths
with `files` in ESLint or `overrides` in Oxlint.

## Check Vue, Svelte and Astro files

Choose the formats your app uses. Install each selected compiler alongside Bretelles.
Keep your existing framework presets and native rules.

```ts
// bretelles.config.ts
import { defineBretelles } from "bretelles";
import { eslint } from "bretelles/eslint";
import { astro, svelte, vue } from "bretelles/formats";

export default defineBretelles({
  formats: [vue(), svelte(), astro()],
  linters: [eslint()],
});
```

For example, `bretelles check src/server/db.ts` can find a forbidden import
in an Astro client script while allowing the same import in the server frontmatter.
The [plugin rule](./PLUGINS.md#check-a-component-import) runs under the importer's
native settings. See [compiler dependencies and linter coverage](./LINTERS.md#component-formats).

## Give agents a starting point

Add this to your project's `AGENTS.md` or equivalent.

> Before editing an existing file, run `npx --no-install bretelles rules --file <path>`.
> If you don't have a path yet, run `npx --no-install bretelles rules` for the catalog.
> After editing, check the affected paths together with `npx --no-install bretelles check <path> [more paths...]`.

`bretelles rules` works before the agent knows which files to change. It loads the
project's instructions without scanning the codebase or running the linter.
Once the path is known, `rules --file` checks the native configuration for that file,
including nested configs and overrides. Look for the severity and the config path.
A `[warning · review]` label means Bretelles routes this warning to the review list.
An `unknown` status means the host did not provide enough evidence to decide.
Use `--details` to include disabled rules in the terminal. JSON always includes them.
For rules that follow imports across files, [`bretelles explain <path>`](./PROJECT.md#inspect-data-without-running-the-linter)
shows which files belong to the shared index. A projection only previews source settings.

```sh
npx --no-install bretelles rules oxlint/max-params
npx --no-install bretelles rules --file src/cart.ts
npx --no-install bretelles check src/cart.ts
npx --no-install bretelles check --json
```

In CI, run `bretelles check` from a package script to check the whole project. A violation
exits with code 1. An invalid configuration or incomplete check exits with code 2.
JSON keeps the original diagnostic, the guideline and the source location together.
If the check fails with zero errors, look at [`linters[].failure`](./LINTERS.md#keep-reviews-separate-from-violations)
for a warning limit or an unexplained native exit.

## Check a convention specific to your project

Suppose a view imports the database directly. Your team wants data to come from a route
loader. Use `defineRules` to write the check and its guideline together. A plugin groups
the rules under one name, such as `shop`.

```ts
// lint/shop.ts
import { definePlugin, defineRules, noImports } from "bretelles/plugin";

const rules = defineRules({
  "view-database": {
    guideline: "Load data in the route loader and pass the result to the view.",
    rule: noImports({ from: "src/views/**", to: "src/server/db.ts" }),
  },
});

export default definePlugin({
  name: "shop",
  sources: {},
  rules,
});
```

Register the plugin in `oxlint.config.ts`. To enable all of its rules by default, pass it
to `configureRules`. Keep your existing native settings in the first argument and the
named `bretelles` export from above.

```ts
import shop from "./lint/shop.ts";

const configured = configureRules({}, { plugins: [shop], defaultSeverity: "error" });

export default defineConfig({
  jsPlugins: ["./lint/shop.ts"],
  rules: configured.rules,
});
```

Bretelles finds the guideline through `jsPlugins`. You can also enable an individual rule
with `configureRules({ "shop/view-database": "error" })` or
[select rules for review](./LINTERS.md#keep-reviews-separate-from-violations) across plugins.
The same plugin works with [`eslint()` and `bun()`](./LINTERS.md#register-a-plugin-once).
`sources: {}` lets Bretelles follow imports across files. Checking `src/server/db.ts`
also checks the views that import it. Each view keeps its native overrides. [See how Bretelles selects files](./PROJECT.md#check-a-path)
and when it needs a full lint pass.
Use [callback and call order helpers](./PLUGINS.md#check-callbacks-and-call-order) for local
checks such as keeping XState selectors read-only or using a Drizzle transaction handle.
The same `rule` field accepts [a complete linter rule](./PLUGINS.md#use-a-native-rule)
with its options, hooks or autofixes.

For several projects, [publish a typed plugin and a versioned preset](./PLUGINS.md#publish-a-shared-plugin).
The author exports `const recommended = definePreset(guard, { "no-raw-db": "error" })`.
Consumers use `rules: recommended()` or `rules: recommended("policy")` for a plugin registered as `policy`.
Use `defaultSeverity` in `configureRules` to enable every rule the plugin ships.
[Route checks by file type](./LINTERS.md#split-targeted-checks-between-linters) while
keeping incoming imports in scope.

## Test your guidelines

[Run your plugin against sample files](./PLUGINS.md#test-a-native-rule) with `runLint` from
`bretelles/testing`. Check that a forbidden import triggers the right instruction and an allowed
import stays clean. Use your existing test runner and assertions.

## Guides

- [Configure your linter, warnings and human review](./LINTERS.md)
- [Write native rules for imports, registrations and dependency cycles](./PLUGINS.md)
- [Use the TypeScript SDK for project snapshots and source selection](./PROJECT.md)
- [Build and test Bretelles](./CONTRIBUTING.md)

<sub>[Pronunciation by Nicolas Vion](https://commons.wikimedia.org/wiki/File:Fr-bretelles.ogg), [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/deed.en), via Wikimedia Commons.</sub>
