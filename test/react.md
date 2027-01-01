# React effect feedback checks

The [preset guide](../PRESETS.md#react) describes the public options. React
requires [a state update and a changed trigger](https://react.dev/reference/react/useEffect#my-effect-keeps-re-running-in-an-infinite-cycle)
for feedback. [Batching and `Object.is` bailouts](https://react.dev/reference/react/useState#setstate-caveats)
can break a structural cycle. The detector describes a path and its uncertainty.

## What ran

Before the change, the CLI built from `68256c1` (0.4.0) rejected a default
import, an online status listener and a metrics fetch with the same
`react/no-product-effects` rule. Excluding the listener file cleared only
its finding. The installed-package tests now exercise both policies.
The [source fixtures](../src/react.test.ts) cover binding resolution, scopes,
diagnostic paths, line shifts and large graphs.

The comparison used 12 JSX files with direct React imports. The two
[Hooks plugin](https://react.dev/reference/eslint-plugin-react-hooks) checks
look for [missing inputs](https://react.dev/reference/eslint-plugin-react-hooks/lints/exhaustive-deps)
and [synchronous setters](https://react.dev/reference/eslint-plugin-react-hooks/lints/set-state-in-effect).
ESLint 10.17.0 with eslint-plugin-react-hooks 7.1.1 produced the same results
with those rules and with its recommended Hooks configuration.
[Oxlint](https://oxc.rs/docs/guide/usage/linter/rules/react/set-state-in-effect.html)
1.98.0 with both React rules agreed on this sample.

| Fixture | ESLint and Oxlint | Bretelles |
| --- | --- | --- |
| Fetch writes `metrics`, inputs `[dateRange, metrics]` | Silent | One review |
| Same fetch, `[metrics]` | Missing `dateRange` | One review |
| Same fetch, `[dateRange]` | Silent | Silent |
| Direct and functional increments | Synchronous setter in each | One issue each |
| Functional increment with no dependency array | Both rules | One issue |
| Two effects increment each other's input | Two synchronous setters | One path through both effects |
| Two requests update each other's input | Silent | One review through both requests |
| Two effects copy each other's input | Two synchronous setters | One review |
| Mount initialization and guarded clamp | Synchronous setter in each | Silent |
| Fresh object input and fresh array write | Both rules | One review |

The Babel React Compiler plugin 1.0.0 with Babel 7.29.21 logged compilation
success for all 12 and no cycle diagnostic. [Biome](https://biomejs.dev/linter/rules/use-exhaustive-dependencies/javascript/)
2.6.12 flagged the extra `metrics` dependency, with no finding for either
two-effect increment or request chain. [React Doctor](https://www.react.doctor/docs/rules)
0.9.23 flagged direct and functional updates and reported both ends of the
synchronous chain. It was silent on the complete metrics example and the
two-request chain. These observations apply to these fixtures and settings.

## Runtime evidence and limits

`npm run test:package` runs [22 scenarios](react-runtime.mjs) against the
installed preset and React DOM 19.3.1 in development. Each pair uses the
same source. The harness stops at six commits, controls every promise and
makes no network requests. Reaching the bound demonstrates repeated updates
within that window. It cannot establish infinite execution.

| Result | Observation |
| --- | --- |
| True positives | Five blocking paths reached the bound (counter, memoized updater, actionless reducer, paired increments, paired effects without arrays). Three reviews also reached it (fresh dependencies, unequal copies, fresh responses). |
| False positives | No blocking findings on the 14 finite or externally driven runs. Four reviews settled (equal copies, inverse changes, cancelling writes, reused response identity). |
| False negatives | No missed repetition among the 22 runs. Three separate probes reached the bound silently, as detailed below. |
| Unsupported | A derived numeric input and a memoized input accounted for two misses. Cross-component flows, module wrappers, computed hook access, action-dependent reducers and general data flow are outside the current analysis. |
| Intentionally unreported | The third miss used `if (count >= 0)` with a nonnegative initial count. The check skips guarded control flow, ambiguous batches in one setup, cleanups, uncalled helpers and unknown registrations. |

The subscription test observes two setups in development Strict Mode, one
active listener, two external events and no listener after unmount.
[`useInsertionEffect`](https://react.dev/reference/react/useInsertionEffect#caveats)
disallows state updates. Only the opt-in import policy covers that hook.

The [memoized updater](https://react.dev/reference/react/useCallback#updating-state-from-a-memoized-callback)
and [reducer](https://react.dev/reference/react/useReducer#caveats) counters both
advanced from zero to five. Capturing zero in the callback or depending only
on the stable callback settled at one. The identity reducer stayed at zero
and a capped increment stopped at two.

To reproduce the three misses, start a counter at zero and increment it
from an effect. Depend on a local `const doubled = count * 2`, depend on
`useMemo(() => count * 2, [count])`, or depend on `count` and guard the
increment with `count >= 0`.

An additional graph check generated all 512 directed graphs on three states,
including self-edges, first with increments and then with promise updates.
In both runs, 487 graphs had a closed path and 25 were acyclic. Every reported
step was present in the input graph. This checks structural reachability only.

## Cost

Run `npm run build` in each checkout. From this checkout run
`node test/react-benchmark.mjs <built-checkout>` for each version.
The [benchmark](react-benchmark.mjs) times `project.inspect` with `react()`
on the same generated workloads. Each number is the median of three process
medians on Node 26.15.1, with two warm-ups and seven measurements per workload.
The order alternated. Timings are local observations in milliseconds.

| Workload | 0.4.0 | New default |
| --- | ---: | ---: |
| 300 files without React | 35.8 | 35.6 |
| 300 independent fetches | 48.3 | 49.8 |
| 300 fetches feeding back | 47.1 | 80.2 |
| One selected file among 300 fetches feeding back | 47.4 | 48.4 |
| One 1,000-effect ring | 24.7 | 54.0 |

Differences near 1 ms were within run-to-run variation. Both versions scan
the module graph. Only selected candidate files need an
extra batch of symbol lookups. The old preset stopped at the import policy.
The new check builds local graphs and returns 300 reviews or a 1,000-step
path in the two heavy cases. Iterative strongly connected components and
breadth-first search avoid enumerating cycles. Within each group the check
prefers a direct update, then the earliest trigger with a shortest return path.
