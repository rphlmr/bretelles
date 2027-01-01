# bretelles

## 0.4.0

### Minor Changes

- Use `forbid-reachable-import` to restrict dependencies through intermediate modules. Choose `runtime` or `all` and inspect the shortest offending path in the CLI or JSON. Existing `forbid-import` rules stay direct. If you handle every issue code, add `restricted_path` and `restricted_file` to your switch.

  - Reject unclassified sources with `forbid-file`. Reuse your layer selectors in `files({ under: "src", except: [ui, services, database] })`.
  - Set `registryImport: "side-effect"` on `operationRegistry()` or `require-registration` to require a standalone top-level load of each declaration. The default still accepts lazy imports.
  - Use `check --explain` and `--discover` to see which named rules cover a file and find missing local targets. Run `bretelles presets extend` for tested policy examples.
  - Match installed package aliases with `resolvedPackages`, restrict direct value re-exports with `forwards` and verify each emitted entry with `testDeclarations({ entries, allowFiles })`. The ratchet tracks each matched package and phase for direct `resolvedPackages` rules.
  - Checks now distinguish inline types supplied by another package and follow local aliases of Node loaders. Calls to `createRequire` loaders, `module.require` and CommonJS `require` in `.cjs` and `.cts` ignore TypeScript path mappings. Projects may see new findings for previously missed imports or unknown loader bases.

## 0.3.0

### Minor Changes

- Start UI-independent features with `bretelles init --headless`. Add `--react` for a React host. Existing configs and the default starter keep their current behavior.

  - Use `headlessFeatures()` for named public operations, private contracts, named options, explicit contract members, strict paths and checks on UI dependencies and JSX.
  - Compose `workflows()`, `hosts()`, `electronIpc()`, `layers()`, `operationRegistry()` and `portableModule()` with project rules. The headless starter includes workflows.
  - Discover policies with `bretelles presets [name] [--json]` and extend them with `definePreset({ extends, rules })`.
  - Use `namedOptions()` and `noJsx()` independently. See the included `PRESETS.md` for examples and migration guidance.

## 0.2.0

### Minor Changes

- Replace native linter adapters with a standalone TypeScript architecture checker.
- Add project policies, opt-in rules and React presets. Layered roots keep adjacent features independent by default.

## 0.1.1

### Patch Changes

- 23631aa: Treat packages linked from another checkout as external dependencies. This prevents false `missing` results and duplicate entries for imports that mix runtime values and types.

## 0.1.0

### Minor Changes

- 91e5b5e: Give coding agents project guidelines alongside Oxlint, ESLint and Bun diagnostics. Read the conventions with `bretelles rules` and check a file or the whole project with `bretelles check`.

  Write native plugins with `bretelles/plugin` and test them with `bretelles/testing`. Register a plugin once in your linter config to share its guidelines and keep cross-file checks in scope.
