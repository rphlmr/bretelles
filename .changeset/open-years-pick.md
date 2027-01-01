---
bretelles: minor
---

Use `forbid-reachable-import` to restrict dependencies through intermediate modules. Choose `runtime` or `all` and inspect the shortest offending path in the CLI or JSON. Existing `forbid-import` rules stay direct. If you handle every issue code, add `restricted_path` to your switch.

- Use `check --explain` and `--discover` to see which named rules cover a file, including on clean projects. Run `bretelles presets extend` for tested policy examples.
- Match installed package aliases with `resolvedPackages`, restrict direct value re-exports with `forwards` and limit local declaration references with `allowFiles`.
- Checks now distinguish inline types routed to a different package and recognize renamed `createRequire` loaders and `module.require`. Projects may see new findings for previously missed imports or unknown loader bases.
