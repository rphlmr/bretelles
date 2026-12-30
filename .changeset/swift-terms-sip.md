---
bretelles: minor
---

Enable rules from one or more Bretelles plugins with `configureRules({}, { plugins, defaultSeverity: "error", review })`. Each ID in `review` defaults to a warning and goes to review. Explicit rule settings take precedence. Pass the result of `configureRules()` to `oxlint()` to type-check additional `reviewWarnings` against configured rule IDs.

Use `maxParameters` from `bretelles/plugin` to check internal and external signatures separately with a shared limit.
