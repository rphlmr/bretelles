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

Bretelles requires Node.js 24.24+ and uses the linter installed in your project.

## Give a rule a guideline

With Oxlint, write the instruction next to the setting in `oxlint.config.ts`.

```ts
// oxlint.config.ts
import { defineConfig } from "oxlint";
import { defineBretelles } from "bretelles";
import { defineRules, oxlint } from "bretelles/oxlint";

const { rules, guidelines } = defineRules({
  "max-params": {
    rule: ["error", { max: 2 }],
    guideline: "Pass one object with named properties and update all callers.",
  },
  "no-debugger": "error",
});

export default defineConfig({ rules });
export const bretelles = defineBretelles({ linters: [oxlint(guidelines)] });
```

Oxlint and your editor read the default export. Bretelles reads the named `bretelles` export
from the same file.

You can also [annotate existing rules](./LINTERS.md#annotate-an-existing-config) in any
supported linter, including a project using JSON. Bretelles retains native findings even when they have no guideline.
By default, [strict mode](./LINTERS.md#strict-mode) also rejects inline lint suppressions
in checked JavaScript and TypeScript files.

## Give agents a starting point

Add these two sentences to your project's `AGENTS.md` or equivalent.

> Before editing, run `npx --no-install bretelles rules` to read our conventions.
> After editing, run `npx --no-install bretelles check <path>` on the affected files.

`bretelles rules` works before the agent knows which files to change. It loads the
project's instructions without scanning the codebase or running the linter.

```sh
npx --no-install bretelles rules oxlint/max-params
npx --no-install bretelles check src/cart.ts
npx --no-install bretelles check --json
```

In CI, run `bretelles check` from a package script to check the whole project. A violation
exits with code 1. An invalid configuration or incomplete check exits with code 2.
JSON keeps the original diagnostic, the guideline and the source location together.

## Check a convention specific to your project

Suppose a view imports the database directly. Your team wants data to come from a route
loader. If a built-in rule already detects the import, attach a guideline to it. Otherwise,
write the rule in a native plugin.

```ts
// lint/shop.ts
import { definePlugin, defineRules, noImports } from "bretelles/plugin";

const rules = defineRules({
  "view-database": {
    guideline: "Load data in the route loader and pass the result to the view.",
    create: noImports({ from: "src/views/**", to: "src/server/db.ts" }),
  },
});

export default definePlugin({
  name: "shop",
  sources: {},
  rules,
});
```

Register the plugin in `oxlint.config.ts` and enable the rule. Keep the existing
`export const bretelles = defineBretelles({ linters: [oxlint(guidelines)] })`.

```ts
export default defineConfig({
  jsPlugins: ["./lint/shop.ts"],
  rules: { ...rules, "shop/view-database": "error" },
});
```

Bretelles finds the guideline through `jsPlugins`. With only plugin rules, use `oxlint()`.
The same plugin works with [`eslint()` and `bun()`](./LINTERS.md#register-a-plugin-once).
`sources: {}` lets Bretelles follow imports across files. Checking `src/server/db.ts`
also checks the views that import it. Each view keeps its native overrides. [See how Bretelles selects files](./PROJECT.md#check-a-path)
and when it needs a full lint pass.
For a rule with options, hooks or autofixes, [keep the complete native rule](./PLUGINS.md#use-a-native-rule).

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
