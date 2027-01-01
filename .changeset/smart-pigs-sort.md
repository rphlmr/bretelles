---
bretelles: minor
---

Breaking change for React projects. The `react()` preset and `init --react` now allow effects and default React imports. Use `react({ effects: "forbid" })` for the strict import policy. An explicit `from` selector still restricts imports in the selected files.

- Trace local state feedback through one or more effects with `react/effect-cycle`. The check recognizes direct updates, called `useCallback` helpers with simple functional updates and `dispatch()` calls with simple inline reducers. Uncertain paths such as promise continuations produce non-blocking reviews.
- Inspect the effect, intervening calls and update locations in the CLI or in `effect_cycle` JSON results. Use `detectCycles` to scope this check independently of import restrictions.
