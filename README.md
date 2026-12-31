# Bretelles

Check the architecture of a JavaScript or TypeScript project. Bretelles reads the whole
dependency graph, even when reporting on one file. It runs independently of your linter.

## Start with one feature

Use Node 24.24+ and install the standalone 0.2 release as a dev dependency.
For a preview, install the supplied local tarball instead of the registry version.

```sh
npm install --save-dev --save-exact bretelles@0.2.0
npx --no-install bretelles init --react
npx --no-install bretelles check --discover
```

Omit `--react` outside React. Init writes only `bretelles.config.ts` in the current
directory and refuses to overwrite it. Commit the policy and lockfile. Add
`bretelles check` to your normal check alongside native lint, type checks and tests.

The starter groups folders under src by feature. Import a neighbor's
`catalog/api.public.ts` or `catalog/contract.ts` from `basket/page.ts`. Importing
`catalog/service.ts` directly should fail with `private_import`. Verify both calls
using your actual resolver and file extensions. Use `--explain` and `--trace-imports`
to check ownership, packages and resolution before enforcing the policy.

## Project policy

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

- Core checks include private imports, workspace exports, unresolved imports, cycles,
  production dependencies on tests and inline lint suppressions. Explicitly approve
  startup wiring with `defineWiring`. Use `layout` for ownership and `inventory:
  { source: "git" }` for tracked and unignored new files.
- Plugins provide `maxParameters`, `kebabCasePaths` and `explicitMembers` from
  `bretelles/signatures`, `bretelles/paths` and `bretelles/contracts`. Choose one
  owner for each check. Signature reviews are advisory for externally imposed calls.
- `definePreset({ rules })` bundles rules. Project rules precede presets. Duplicate
  source checks are errors. The React preset uses `noProductEffects` from
  `bretelles/react` and requires named runtime imports. Narrow its scope with
  `react({ from: files({ except: ["src/clock/binding.ts"] }) })` only for an
  isolated external binding with tested cleanup.
- Use `bretelles/testing` for fixture, layout, rule, adoption and consumer tests,
  `bretelles/portability` for portable module contracts and `bretelles/adoption`
  for comparing findings. `project.inspect({ root })` exposes sources, dependencies,
  issues and reviews. Keep product-specific checks in the consumer.

## Adoption

Run the CLI from a trusted directory. It executes that directory's config, including
when inspecting another checkout with `--root`. Use `check --json` for automation.
Exit 0 means success, 1 means violations or stale debt, 2 means invalid input or an
incomplete scan. Run `check --help` for all modes.

Compare the existing and proposed checks on real consumers and deliberate violations.
For reviewed legacy debt, use `check --baseline init` once, commit the baseline,
then run `check --ratchet --base <protected-sha>` in CI. Use `check --baseline prune`
to remove resolved entries. The default check remains strict.

See [migration](MIGRATION.md) for the break from 0.1.

Use `readImportSpecifiers([{ file, text }])` from `bretelles` for literal imports in a supplied batch of source files, including tests and declarations. It returns file, line, column and specifier, skips computed loads and reports syntax errors. Use the project graph for resolution and ownership.

A custom layout can supply `testFiles(file)` to replace the default test convention.
The result applies to graph targets, implementation discovery and ownership markers.
With `by: "layer"`, the directory named by `under` is a container by default.
Adding `src/domain/` keeps `src/shop/` and `src/cart/` independent. For a single
feature such as `under: "src/orders"`, set `root: "owner"` to group adjacent
folders like `tasks/` and `log/` when a direct layer such as `domain/` contains
an implementation. Without a direct layer those folders stay independent.
For signatures, `reviewInterface(name, kind)` receives `function-type`, `method`,
`call` or `construct`. Return true only for externally imposed signatures.
