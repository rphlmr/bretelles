---
bretelles: minor
---

Define native rules and helpers with `rule` beside `guideline`. Publish typed rule selections with `definePreset` and choose a plugin alias when you use them. Use `configureRules` for typed Oxlint settings and plugin defaults.

- Check callbacks, transaction handles, call order and signatures with `noCallsInCallback`, `noReceiverInCallback`, `requireCallOrder` and `maxParameters`.
- Inspect effective settings and reviews with `rules --file`. Route targeted checks across linters while preserving incoming violations, strict suppression checks and native warning limits.
- Follow TypeScript project references and workspace dependencies. Test packaged plugins with `runLint` and `verifyLint` in isolated consumers.
