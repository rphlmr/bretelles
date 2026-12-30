---
bretelles: minor
---

Define native rules and helpers with `rule` beside `guideline`. Use `configureRules` for typed Oxlint settings, shared presets and plugin defaults.

- Check callbacks, transaction handles, call order and signatures with `noCallsInCallback`, `noReceiverInCallback`, `requireCallOrder` and `maxParameters`.
- Inspect effective settings and reviews with `rules --file`. Route targeted checks across linters while preserving incoming violations, strict suppression checks and native warning limits.
- Follow TypeScript project references and workspace dependencies. Test packaged plugins with `runLint` and `verifyLint` in isolated consumers.
