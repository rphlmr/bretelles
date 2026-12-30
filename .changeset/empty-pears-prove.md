---
bretelles: minor
---

Use native plugin IDs for Oxlint settings and reviews. Read rule and guideline maps by local key. Inspect effective settings with `bretelles rules --file <path>` and route targeted checks by adapter. The CLI reports index coverage separately from native file counts.

Replace top-level `checked` with `index?.selected` and read `discover` entries from `rules` in JSON. Custom adapters receive a named object in `prepare`.

Follow TypeScript project references and pnpm workspace declarations. Keep indexed private targets visible to incoming checks. Verify Oxlint fixtures in their own project and preserve native plugin failures.
