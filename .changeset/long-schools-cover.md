---
bretelles: minor
---

Use `rule` beside `guideline` for both Bretelles helpers and complete linter rules. In plugin entries, replace `create: helper` and `native: existingRule` with `rule: helper` and `rule: existingRule`. Keep the linter rule’s own `create` or `createOnce` method. Rename `defineRules` from `bretelles/oxlint` to `configureRules`. The plugin export `defineRules` keeps its name.
