---
bretelles: minor
---

Use `forbid-reachable-import` to restrict dependencies through intermediate modules. Choose `runtime` or `all` and inspect the shortest offending path in the CLI or JSON. Existing `forbid-import` rules stay direct. If you handle every issue code, add `restricted_path` and `restricted_file` to your switch.

- Reject unclassified sources with `forbid-file`. Reuse your layer selectors in `files({ under: "src", except: [ui, services, database] })`.
- Set `registryImport: "side-effect"` on `operationRegistry()` or `require-registration` to require a standalone top-level load of each declaration. The default still accepts lazy imports.
- Use `check --explain` and `--discover` to see which named rules cover a file and find missing local targets. Run `bretelles presets extend` for tested policy examples.
- Match installed package aliases with `resolvedPackages`, restrict direct value re-exports with `forwards` and verify each emitted entry with `testDeclarations({ entries, allowFiles })`. The ratchet tracks each matched package and phase for direct `resolvedPackages` rules.
- Checks now distinguish inline types supplied by another package and follow local aliases of Node loaders. Calls to `createRequire` loaders, `module.require` and CommonJS `require` in `.cjs` and `.cts` ignore TypeScript path mappings. Projects may see new findings for previously missed imports or unknown loader bases.
