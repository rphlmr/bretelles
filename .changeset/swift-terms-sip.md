---
bretelles: minor
---

Enable rules from one or more Bretelles plugins with `configureRules({}, { plugins, defaultSeverity: "error", review })`. Each ID in `review` gets a warning and goes to review. For a rule with an explicit setting, use `oxlint(configured, { reviewWarnings })` to review warnings under its configured ID.

Use `maxParameters` from `bretelles/plugin` to check internal and external signatures separately with a shared limit.
