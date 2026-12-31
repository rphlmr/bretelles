# Moving from 0.1 to 0.2

This release replaces the native linter adapters and the old SDK. Keep using 0.1
until each existing project rule has a verified owner. Keep the current checks
running while qualifying a separate installation.

1. Inventory your existing rules and exceptions. Keep syntax, style and framework
   checks in your own linter. Remove adapter imports only after migrating users.
2. Run `bretelles init` in a clean directory. Define project boundaries in
   `bretelles.config.ts`. Use `--react` for a new React policy. Keep existing
   React checks when their scope or semantics differ.
3. For an embedded checker, import from the package instead of internal files.
   Replace coding.maxParameters with maxParameters({ max: 2 }) in rules and move
   reviewInterface into its options. Register path and contract plugins as needed.
   Inline lint suppressions are checked by default.
4. Compare ownership, resolved imports, findings, reviews and relevant negative
   fixtures. Run `bretelles check` alongside native lint in CI. Retire only checks
   with equivalent coverage. Remove obsolete embedded sources after qualification.

The CLI uses Node's TypeScript support for the config. Use erasable syntax, explicit
relative extensions and runtime-resolvable imports. The package ships ESM and types.
