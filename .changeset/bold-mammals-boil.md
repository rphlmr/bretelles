---
bretelles: minor
---

Return `checkedFiles` for every targeted check in custom adapters, including `[]` when no files matched. Bretelles now verifies coverage across adapters and respects explicit native file selections under Git ignores.

Report uncertain override matches as `unknown`. Distinguish runtime and type-only namespace access and expose `phase` on ambiguous re-exports.
