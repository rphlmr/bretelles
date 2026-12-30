---
bretelles: minor
---

Define native rules and helpers with `rule` beside `guideline`. Publish typed rule selections with `definePreset` and choose a plugin alias when you use them. Use `configureRules` for typed Oxlint settings and plugin defaults.

- Check callbacks, transaction handles, call order and signatures with `noCallsInCallback`, `noReceiverInCallback`, `requireCallOrder` and `maxParameters`.
- Inspect effective settings and reviews with `rules --file`. Route targeted checks across linters while preserving incoming violations and native warning limits.
- Keep lint settings in project config. Strict mode rejects inline directives with `bretelles/no-inline-config` and exposes them through `runLint(...).directives`.
- Follow TypeScript project references and workspace dependencies. Test packaged plugins with `runLint` and `verifyLint` in isolated consumers.
- Run Bretelles on Node.js 26 LTS (`^26.13.0`).
- Select Vue, Svelte and Astro with `bretelles/formats`. Check component comments and distinguish scripts and templates with `edge.region`.
