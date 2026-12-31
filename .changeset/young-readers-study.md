---
"bretelles": minor
---

Start UI-independent features with `bretelles init --headless`. Add `--react` for a React host. Existing configs and the default starter keep their current behavior.

- Use `headlessFeatures()` for named public operations, private contracts, named options, explicit contract members, strict paths and checks on UI dependencies and JSX.
- Compose `workflows()`, `hosts()`, `layers()`, `operationRegistry()` and `portableModule()` with project rules. The headless starter includes workflows.
- Use `namedOptions()` and `noJsx()` independently. See the included `PRESETS.md` for examples and migration guidance.
