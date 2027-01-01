import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { defineProject, defineRules, files } from "./index.ts";
import { compareBaseline } from "./adoption.ts";
import { react } from "./presets.ts";
import { effectCycles, noProductEffects } from "./react.ts";
import { createFixture, testProject } from "./testing.ts";

const file = "src/dashboard.tsx";
const project = defineProject({ presets: [react()] });
const imports = 'import { useState, useEffect } from "react";';
const counter = "const [count, setCount] = useState(0);";
const pair = "const [a, setA] = useState(0); const [b, setB] = useState(0);";

function dashboard(...body: string[]) {
  return [
    imports,
    "export function Dashboard({ dateRange, store, page }) {",
    ...body,
    "return null;",
    "}",
  ].join("\n");
}

function inspect(source: string) {
  using fixture = createFixture({ files: { [file]: source } });
  return project.inspect({ root: fixture.root });
}

const direct = dashboard(counter, "useEffect(() => { setCount(count + 1); }, [count]);");
const metrics = (deps: string) =>
  dashboard(
    "const [metrics, setMetrics] = useState([]);",
    "useEffect(() => {",
    "  fetchMetrics(dateRange).then(res => {",
    "    setMetrics(res.data);",
    "  });",
    `}, [${deps}]);`,
  );

testProject(project, {
  name: "the React preset checks feedback while allowing synchronization",
  valid: [
    { [file]: 'import React, { useEffect, useLayoutEffect, useInsertionEffect } from "react";' },
    { [file]: metrics("dateRange") },
    { [file]: dashboard(counter, "useEffect(() => setCount(1), []);") },
  ],
  invalid: [
    {
      files: { [file]: direct },
      at: [{ file, line: 4, code: "effect_cycle", ruleId: "react/effect-cycle" }],
    },
  ],
  review: [
    {
      files: { [file]: metrics("dateRange, metrics") },
      at: [{ file, line: 4, code: "effect_cycle" }],
    },
  ],
});

await test("one ordered path connects both effects and the setters they actually call", () => {
  const report = inspect(
    dashboard(
      pair,
      "useEffect(() => { setB(a + 1); }, [a]);",
      "useEffect(() => { setA(b + 1); }, [b]);",
    ),
  );
  assert.equal(report.issues.length, 1);
  assert.deepEqual(report.reviews, []);
  const [issue] = report.issues;
  assert.ok(issue?.code === "effect_cycle");
  assert.equal(issue.component, "Dashboard");
  assert.equal(issue.confidence, "high");
  assert.deepEqual(
    issue.cycle.map(({ state, effect, update, nextState }) => [
      state,
      effect.hook,
      effect.line,
      update.setter,
      update.line,
      update.column,
      nextState,
    ]),
    [
      ["a", "useEffect", 4, "setB", 4, 19, "b"],
      ["b", "useEffect", 5, "setA", 5, 19, "a"],
    ],
  );
});

await test("the strict rule owns rejected imports and adapters still get cycle checks", () => {
  const adapter = "src/binding.ts";
  const from = files({ except: [adapter] });
  using fixture = createFixture({ files: { [file]: direct, [adapter]: direct } });
  const options = { root: fixture.root };
  for (const policy of [
    defineProject({ presets: [react({ effects: "forbid", from })] }),
    defineProject({ presets: [react({ from })] }),
    defineProject({ presets: [react()], rules: [noProductEffects({ from })] }),
  ]) {
    const report = policy.inspect(options);
    assert.deepEqual(
      report.issues.map((item) => [item.file, item.code]),
      [
        [adapter, "effect_cycle"],
        [file, "restricted_import"],
      ],
    );
    assert.deepEqual(report.reviews, []);
  }
});

await test("a rule about an unrelated binding on the same import cannot hide feedback", () => {
  const other = defineRules("forbid-import", {
    "app/no-id": { target: "react", members: ["useId"], message: "Use the supplied id." },
  });
  using fixture = createFixture({
    files: { [file]: direct.replace("{ useState", "{ useId, useState") },
  });
  const policy = defineProject({ presets: [react()], rules: [other] });
  const input = { root: fixture.root };
  assert.deepEqual(
    policy.inspect(input).issues.map((issue) => issue.code),
    ["restricted_import", "effect_cycle"],
  );
  assert.deepEqual(policy.discover(input).report, policy.inspect(input));
});

await test("cycle scope is independent of the import policy and of reporting scope", () => {
  const adapter = "src/binding.ts";
  const other = "src/helper.ts";
  const from = files({ only: [adapter] });
  using fixture = createFixture({
    files: {
      [adapter]: metrics("dateRange, metrics"),
      [file]: direct,
      [other]: "export const test = true;",
      "src/panel.test.ts": direct,
    },
  });
  const input = { root: fixture.root };
  const normal = project.inspect(input);
  assert.deepEqual(
    normal.issues.map((item) => item.file),
    [file],
  );
  assert.deepEqual(
    normal.reviews.map((item) => item.file),
    [adapter],
  );
  const selected = project.inspect({ ...input, scope: [adapter] });
  assert.deepEqual(selected.dependencies, normal.dependencies);
  assert.deepEqual(selected.issues, []);
  assert.deepEqual(selected.reviews, normal.reviews);
  for (const policy of [
    defineProject({ presets: [react({ effects: "allow", detectCycles: from })] }),
    defineProject({ rules: [effectCycles({ from })] }),
  ]) {
    const result = policy.discover(input);
    assert.equal(result.coding.effectCycles, 1);
    assert.deepEqual(result.report.issues, []);
    assert.deepEqual(result.report.reviews, normal.reviews);
    assert.deepEqual(result.baseline.entries, []);
  }
  const disabled = defineProject({ presets: [react({ detectCycles: false })] }).inspect(input);
  assert.deepEqual(disabled, defineProject({}).inspect(input));
  const strict = defineProject({ presets: [react({ effects: "forbid", detectCycles: false })] });
  assert.deepEqual(
    strict.inspect(input),
    defineProject({ rules: [noProductEffects()] }).inspect(input),
  );
  assert.throws(
    () => defineProject({ rules: [effectCycles()], presets: [react()] }).inspect(input),
    /Duplicate source check/,
  );
  // @ts-expect-error An explicit allow policy has no import ban to scope.
  assert.throws(() => react({ effects: "allow", from }), /from/);
  for (const options of [
    { effects: "ignore" },
    { detectCycles: 1 },
    { detectCycles: async () => true },
    { cycle: false },
  ]) {
    // @ts-expect-error Invalid JavaScript configurations also fail at runtime.
    assert.throws(() => react(options));
  }
});

await test("two independent cycles remain distinct through discovery and line shifts", () => {
  const source = dashboard(
    pair,
    counter,
    "useEffect(() => setB(a + 1), [a, a]);",
    "useEffect(() => log(a, b), [a, b]);",
    "useEffect(() => setCount(n => n + 1), [count]);",
    "useEffect(() => setA(b + 1), [b]);",
  );
  using fixture = createFixture({ files: { [file]: source } });
  const options = { root: fixture.root };
  const original = project.discover(options);
  assert.deepEqual(
    original.report.issues.map((issue) => issue.line),
    [5, 7],
  );
  assert.deepEqual(original.report, project.inspect(options));
  assert.equal(original.baseline.entries.length, 2);
  assert.notDeepEqual(original.baseline.entries[0], original.baseline.entries[1]);
  writeFileSync(join(fixture.root, file), `\n\n${source}`);
  assert.deepEqual(project.discover(options).baseline, original.baseline);
  writeFileSync(join(fixture.root, file), source.replaceAll("count", "pageCount"));
  const diff = compareBaseline({ current: project.discover(options), baseline: original.baseline });
  assert.equal(diff.added.length, 1);
  assert.equal(diff.retired.length, 1);
});

await test("a shorter async shortcut cannot downgrade a blocking path", () => {
  const report = inspect(
    dashboard(
      pair,
      "useEffect(() => { load().then(setA); }, [a]);",
      "useEffect(() => setB(a + 1), [a]);",
      "useEffect(() => setA(b + 1), [b]);",
    ),
  );
  const [issue] = report.issues;
  assert.equal(report.issues.length, 1);
  assert.ok(issue?.code === "effect_cycle");
  assert.equal(issue.cycle.length, 2);
  assert.deepEqual(report.reviews, []);
});

await test("an actual local module mapped to react is not a React hook provider", () => {
  using fixture = createFixture({
    files: {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { react: ["./src/custom.ts"] } },
      }),
      "src/custom.ts": "export const useState = () => []; export const useEffect = () => {};",
      [file]: direct,
    },
  });
  const report = project.inspect({ root: fixture.root });
  assert.equal(report.dependencies[0]?.target, "src/custom.ts");
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.reviews, []);
});

await test("a long component-local ring has one complete path without recursion or a length limit", () => {
  const length = 1000;
  const report = inspect(
    dashboard(
      ...Array.from({ length }, (_, i) => `const [v${i}, s${i}] = useState(0);`),
      ...Array.from(
        { length },
        (_, i) => `useEffect(() => s${(i + 1) % length}(v${i} + 1), [v${i}]);`,
      ),
    ),
  );
  assert.equal(report.issues.length, 1);
  const [issue] = report.issues;
  assert.ok(issue?.code === "effect_cycle");
  assert.equal(issue.cycle.length, length);
  assert.equal(issue.cycle[0]?.state, "v0");
  assert.equal(issue.cycle.at(-1)?.nextState, "v0");
});

await test("many inputs and writes in one effect give one short witness", () => {
  const keys = Array.from({ length: 1_000 }, (_, i) => String(i));
  const report = inspect(
    dashboard(
      ...keys.map((i) => `const [v${i}, s${i}] = useState([]);`),
      "useEffect(() => {",
      ...keys.map((i) => `s${i}([]);`),
      `}, [${keys.map((i) => `v${i}`).join(",")}]);`,
    ),
  );
  assert.equal(report.issues.length, 1);
  const [issue] = report.issues;
  assert.ok(issue?.code === "effect_cycle");
  assert.equal(issue.cycle.length, 1);
  assert.equal(issue.cycle[0]?.state, "v0");
  assert.equal(issue.cycle[0]?.nextState, "v0");
});

function scanExamples(examples: Record<string, string>) {
  const contents = Object.fromEntries(
    Object.entries(examples).map(([name, text]) => [`src/${name}.tsx`, text]),
  );
  using fixture = createFixture({ files: contents });
  return project.inspect({ root: fixture.root });
}

await test("a directly invoked useCallback can update state through its previous value", () => {
  const report = inspect(`import { useState, useCallback, useEffect } from "react";
function Counter() {
  const [count, setCount] = useState(0);
  const next = useCallback(() => {
    setCount(n => n + 1);
  }, []);
  useEffect(() => next(), [count, next]);
}`);
  assert.deepEqual(report.reviews, []);
  assert.equal(report.issues.length, 1);
  const [issue] = report.issues;
  assert.ok(issue?.code === "effect_cycle");
  const [step] = issue.cycle;
  assert.equal(step?.state, "count");
  assert.equal(step.effect.line, 7);
  assert.deepEqual(step.via, [{ name: "next", kind: "call", file, line: 7, column: 19 }]);
  assert.equal(step.update.setter, "setCount");
  assert.equal(step.update.line, 5);
  assert.equal(step.update.change, "increment");
});

await test("a zero-argument dispatch reports the reducer that changes its own input", () => {
  const report = inspect(`import { useReducer, useEffect } from "react";
function Counter() {
  const [count, dispatch] = useReducer(n => n + 1, 0);
  useEffect(() => dispatch(), [count]);
}`);
  assert.deepEqual(report.reviews, []);
  assert.equal(report.issues.length, 1);
  const [issue] = report.issues;
  assert.ok(issue?.code === "effect_cycle");
  assert.equal(issue.confidence, "high");
  const [step] = issue.cycle;
  assert.equal(step?.state, "count");
  assert.equal(step.nextState, "count");
  assert.deepEqual(step.update, {
    setter: "dispatch",
    change: "increment",
    file,
    line: 4,
    column: 19,
    reducer: { file, line: 3, column: 40 },
  });
});

await test("a callback and an actionless reducer can close a single indirect path", () => {
  const report = inspect(`import * as R from "react";
import { useCallback as memo, useReducer as reduce } from "react";
function useCounters() {
  const [a, setA] = R.useState(0);
  const [b, tick] = reduce(function (n) { return n + 1; }, 0);
  const advance = memo(() => setA(old => old + 1), []);
  const dispatch = tick;
  R.useLayoutEffect(() => dispatch(), [a]);
  R.useEffect(() => advance(), [b, advance]);
}`);
  assert.deepEqual(report.reviews, []);
  assert.equal(report.issues.length, 1);
  const [issue] = report.issues;
  assert.ok(issue?.code === "effect_cycle");
  assert.deepEqual(
    issue.cycle.map(({ state, update, nextState }) => [state, update.setter, nextState]),
    [
      ["a", "dispatch", "b"],
      ["b", "setA", "a"],
    ],
  );
});

function callback(body: string, effect = "useEffect(() => next(), [count, next]);") {
  return `import {useCallback} from "react";
    import {useState,useEffect} from "react";
    function Counter() { ${counter} const next = useCallback(() => ${body}, []); ${effect} }`;
}

function reducer(body: string, effect = "useEffect(() => dispatch(), [count]);") {
  return `import {useReducer} from "react";
    import {useEffect} from "react";
    function Counter() { const [count,dispatch] = useReducer(${body}, 0); ${effect} }`;
}

await test("promise continuations keep memoized updates and dispatches in review", () => {
  const report = scanExamples({
    memoized: callback(
      "setCount(n => n - 1)",
      "useEffect(() => { load().then(next); }, [count, next]);",
    ),
    dispatched: reducer("n => !n", "useEffect(() => { load().then(() => dispatch()); }, [count]);"),
  });
  assert.deepEqual(report.issues, []);
  assert.deepEqual(
    report.reviews.map((review) => {
      assert.ok(review.code === "effect_cycle");
      const [step] = review.cycle;
      return [review.file, step?.via[0]?.kind, step?.update.change];
    }),
    [
      ["src/dispatched.tsx", "then", "toggle"],
      ["src/memoized.tsx", "then", "decrement"],
    ],
  );
});

await test("memoized closures and dispatch calls need evidence of a changing previous value", () => {
  const increment = "setCount(n => n + 1)";
  const report = scanExamples({
    custom:
      "export function useCallback(fn) { return fn; } export function useReducer() { return [0, () => {}]; }",
    captured: callback("setCount(count + 1)"),
    ignoresPrevious: callback("setCount(n => count + 1)"),
    identity: callback("setCount(n => n)"),
    capped: callback("setCount(n => Math.min(n + 1, 2))"),
    guarded: callback("{ if (count < 2) setCount(n => n + 1); }"),
    callbackOnly: callback(increment, "useEffect(() => next(), [next]);"),
    registered: callback(increment, "useEffect(() => { store.subscribe(next); }, [count, next]);"),
    returned: callback(increment, "useEffect(() => next, [count, next]);"),
    shadowed: callback(increment, "useEffect(() => { const next = log; next(); }, [count, next]);"),
    otherCallback: callback(increment).replace("Counter()", "Counter(useCallback)"),
    replaced: callback(increment, "useEffect(() => { next(); setCount(0); }, [count, next]);"),
    customCallback: callback(increment).replace('"react"', '"./custom"'),
    same: reducer("n => n"),
    constant: reducer("n => 1"),
    clamp: reducer("n => Math.min(n + 1, 2)"),
    doubleToggle: reducer("n => !n", "useEffect(() => { dispatch(); dispatch(); }, [count]);"),
    mixedToggle: reducer(
      "n => !n",
      "useEffect(() => { dispatch(); dispatch('extra'); }, [count]);",
    ),
    asyncReducer: reducer("async n => n + 1"),
    capturedReducer: reducer("n => initial + 1").replace("Counter()", "Counter({initial})"),
    action: reducer(
      "(n, action) => action === 'inc' ? n + 1 : n",
      "useEffect(() => dispatch('noop'), [count]);",
    ),
    explicitArgument: reducer("n => n + 1", "useEffect(() => dispatch([]), [count]);"),
    continuation: reducer("n => n + 1", "useEffect(() => { request().then(dispatch); }, [count]);"),
    subscription: reducer(
      "n => n + 1",
      "useEffect(() => { store.subscribe(dispatch); }, [count]);",
    ),
    shadowedDispatch: reducer(
      "n => n + 1",
      "useEffect(() => { function dispatch() {} dispatch(); }, [count]);",
    ),
    otherReducer: reducer("n => n + 1").replace("Counter()", "Counter(useReducer)"),
    customReducer: reducer("n => n + 1").replace('"react"', '"./custom"'),
    unrelated: reducer("n => n + 1", "useEffect(() => dispatch(), [range]);"),
  });
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.reviews, []);
});

await test("updates with a known changing input produce one blocking path per example", () => {
  const examples = {
    direct,
    functional: dashboard(counter, "useEffect(() => setCount(previous => previous + 1), [count]);"),
    missing: dashboard(counter, "useEffect(() => { setCount(previous => previous + 1); });"),
    ignoredValue: dashboard("const [, bump] = useState(0);", "useEffect(() => bump(n => n + 1));"),
    bothMissing: dashboard(pair, "useEffect(() => setB(a + 1));", "useEffect(() => setA(b + 1));"),
    callback: dashboard(
      counter,
      "useEffect(function sync() { setCount(function (prev) { return prev - 1; }); }, [count]);",
    ),
    array: dashboard(
      "const [metrics, setMetrics] = useState([]);",
      "const refresh = () => { setMetrics([]); };",
      "useEffect(() => { refresh(); }, [metrics]);",
    ),
    renderObject: dashboard(
      counter,
      "const next = {};",
      "useEffect(() => setCount(next), [count]);",
    ),
    localArray: dashboard(
      counter,
      "useEffect(() => { const items = []; setCount(items); }, [count]);",
    ),
    helper: dashboard(
      counter,
      "useEffect(reload, [count]);",
      "function reload() { setCount(count + 1); }",
    ),
    invocation: dashboard(counter, "useEffect(() => { (() => setCount(count + 1))(); }, [count]);"),
    custom: `${imports}
      export function useCounter() {
        const [n, write] = useState<number>(0);
        const next = write;
        const input = n;
        useEffect(() => { next(n + 1); }, [input] as const);
        return n;
      }`,
    default: `import R from "react";
      const List = () => {
        const [items, replace] = R.useState([]);
        R.useLayoutEffect(() => replace([...items]), [items]);
        return <li>{items.length}</li>;
      };`,
    namespace: `import * as R from "react";
      function Panel() {
        const [visible, show] = R.useState(false);
        R.useEffect(() => show(!visible), [visible]);
      }`,
    aliases: `import * as R from "react";
      const state = R.useState, sync = R.useEffect;
      function Panel() {
        const [open, toggle] = state(false);
        sync(() => toggle(prev => !prev), [open]);
      }`,
    renamed: `import { useState as state, useEffect as watch } from "react";
      function Show() {
        const [item, set] = state({});
        watch(() => set(old => ({ ...old })), [item]);
      }`,
    three: dashboard(
      pair,
      "const [c, setC] = useState(0);",
      "useEffect(() => setB(a + 1), [a]);",
      "useEffect(() => setC(b + 1), [b]);",
      "useEffect(() => setA(c + 1), [c]);",
    ),
  };
  const report = scanExamples(examples);
  assert.deepEqual(report.reviews, []);
  assert.deepEqual(
    report.issues.map((i) => i.file).toSorted(),
    Object.keys(examples)
      .map((name) => `src/${name}.tsx`)
      .toSorted(),
  );
  for (const issue of report.issues) {
    assert.ok(issue.code === "effect_cycle");
    const [step] = issue.cycle;
    assert.ok(step);
    assert.equal(step.state, issue.cycle.at(-1)?.nextState);
    if (issue.file === "src/three.tsx")
      assert.deepEqual(
        issue.cycle.map((s) => s.state),
        ["a", "b", "c"],
      );
    if (issue.file === "src/missing.tsx") assert.equal(step.trigger, "every-render");
    if (issue.file === "src/bothMissing.tsx")
      assert.deepEqual(
        issue.cycle.map((s) => s.trigger),
        ["every-render", "every-render"],
      );
    if (issue.file === "src/callback.tsx") assert.equal(step.update.change, "decrement");
    if (issue.file === "src/default.tsx") assert.equal(step.effect.hook, "useLayoutEffect");
    if (issue.file === "src/array.tsx") assert.equal(step.via[0]?.name, "refresh");
    if (issue.file === "src/custom.tsx") assert.equal(issue.component, "useCounter");
  }
});

await test("asynchronous paths and structural cycles keep the uncertainty visible", () => {
  const copies = (initial: number) =>
    dashboard(
      counter,
      `const [b, setB] = useState(${initial});`,
      "useEffect(() => setB(count), [count]);",
      "useEffect(() => setCount(b), [b]);",
    );
  const examples = {
    fetch: metrics("dateRange, metrics"),
    incomplete: metrics("metrics"),
    promise: dashboard(counter, "useEffect(() => { load().then(setCount); }, [count]);"),
    variable: dashboard(
      counter,
      "useEffect(() => { const request = load(); request.then(setCount); }, [count]);",
    ),
    chained: dashboard(
      counter,
      "useEffect(() => { load().then(res => res.json()).then(data => setCount(data.total)); }, [count]);",
    ),
    named: dashboard(
      counter,
      "function apply(result) { setCount(result.value); }",
      "useEffect(() => { load().then(apply); }, [count]);",
    ),
    rejected: dashboard(
      counter,
      "useEffect(() => { load().catch(() => setCount(n => n + 1)); }, [count]);",
    ),
    settled: dashboard(
      counter,
      "useEffect(() => { load().finally(() => setCount(count + 1)); }, [count]);",
    ),
    awaited: dashboard(
      counter,
      "useEffect(() => { async function refresh() { const n = await load(); setCount(n); } void refresh(); }, [count]);",
    ),
    tryAwait: dashboard(
      counter,
      "useEffect(() => { async function refresh() { try { const n = await load(); setCount(n); } catch (error) { log(error); } } void refresh(); }, [count]);",
    ),
    iife: dashboard(
      counter,
      "useEffect(() => { void (async () => { setCount(await load()); })(); }, [count]);",
    ),
    awaitedProperty: dashboard(
      counter,
      "useEffect(() => { void (async () => { setCount((await load()).total); })(); }, [count]);",
    ),
    afterProperty: dashboard(
      counter,
      "useEffect(() => { void (async () => { const data = (await load()).data; setCount(n => n + 1); })(); }, [count]);",
    ),
    asynchronousPair: dashboard(
      pair,
      "useEffect(() => { load(a).then(x => setB(x.value)); }, [a]);",
      "useEffect(() => { load(b).then(x => setA(x.value)); }, [b]);",
    ),
    mixed: dashboard(
      pair,
      "useEffect(() => setB(a + 1), [a]);",
      "useEffect(() => { load(b).then(setA); }, [b]);",
    ),
    same: copies(0),
    different: copies(1),
    inverse: dashboard(
      pair,
      "useEffect(() => setB(a + 1), [a]);",
      "useEffect(() => setA(b - 1), [b]);",
    ),
    inverseToggles: dashboard(
      pair,
      "useEffect(() => setB(!a), [a]);",
      "useEffect(() => setA(!b), [b]);",
    ),
    anotherWriter: dashboard(
      counter,
      "useEffect(() => setCount(count + 1), [count]);",
      "useEffect(() => setCount(count), [count]);",
    ),
    oppositeUpdates: dashboard(
      counter,
      "useEffect(() => setCount(n => n + 1), [count]);",
      "useEffect(() => setCount(n => n - 1), [count]);",
    ),
    filters: dashboard(
      "const filters = { page };",
      "const [results, setResults] = useState([]);",
      "useEffect(() => { setResults([]); }, [filters]);",
    ),
  };
  const report = scanExamples(examples);
  assert.deepEqual(report.issues, []);
  assert.deepEqual(
    report.reviews.map((i) => i.file).toSorted(),
    Object.keys(examples)
      .map((name) => `src/${name}.tsx`)
      .toSorted(),
  );
  for (const review of report.reviews) {
    assert.ok(review.code === "effect_cycle");
    assert.equal(review.confidence, "potential");
    assert.equal(review.ruleId, "react/effect-cycle");
    assert.match(review.message, /Potential feedback cycle/);
    assert.doesNotMatch(review.message, /infinite|remove.*dependenc/i);
    if (review.file === "src/fetch.tsx") {
      const [step] = review.cycle;
      assert.deepEqual(
        step?.via.map(({ kind, line }) => [kind, line]),
        [["then", 5]],
      );
      assert.deepEqual(step?.update, {
        file: review.file,
        line: 6,
        column: 5,
        setter: "setMetrics",
        change: "async-result",
      });
    }
    if (review.file === "src/filters.tsx") assert.equal(review.cycle[0]?.dependency, "filters");
    if (review.file === "src/chained.tsx")
      assert.match(review.cycle[0]?.via[0]?.name ?? "", /^load.*then.*then/);
    if (review.file === "src/mixed.tsx") assert.equal(review.cycle.length, 2);
  }
});

await test("independent effects, bailouts, guards and uncalled callbacks do not create paths", () => {
  const effects = {
    listener: dashboard(
      "const [online, setOnline] = useState(true);",
      'useEffect(() => { const sync = () => setOnline(navigator.onLine); window.addEventListener("online", sync); return () => window.removeEventListener("online", sync); }, []);',
    ),
    subscription: dashboard(
      "const [value, setValue] = useState(0);",
      "useEffect(() => { const unsubscribe = store.subscribe(setValue); return unsubscribe; }, [store]);",
    ),
    independent: metrics("dateRange"),
    mount: dashboard(
      "const [ready, setReady] = useState(false);",
      "useEffect(() => setReady(true), []);",
    ),
    normalization: dashboard(
      'const [value, setValue] = useState("");',
      "useEffect(() => setValue(value.trim()), [value]);",
    ),
    oneWay: dashboard(pair, "useEffect(() => setB(a + 1), [a]);", "useEffect(() => log(b), [b]);"),
    constant: dashboard(
      pair,
      "useEffect(() => setB(a + 1), [a]);",
      "useEffect(() => setA(42), [b]);",
    ),
    unrelated: dashboard(pair, "useEffect(() => setB(a + 1), [b]);"),
    shadowedSetter: dashboard(
      counter,
      "useEffect(() => { function setCount() {} setCount(count + 1); }, [count]);",
    ),
    shadowedHook: `${imports} function App(useEffect) { ${counter} useEffect(() => setCount(count + 1), [count]); }`,
    shadowedState: `${imports} function App(useState) { ${counter} useEffect(() => setCount(count + 1), [count]); }`,
    shadowedReact: `import * as R from "react"; function App(R) { const [x, set] = R.useState(0); R.useEffect(() => set(x+1), [x]); }`,
    unrelatedHook: `import { useState } from "react"; import { useEffect } from "./custom-runtime"; function App() { ${counter} useEffect(() => setCount(count + 1), [count]); }`,
    "custom-runtime": "export const useEffect = () => {};",
    types: `import type { useEffect, useState } from "react"; function App() { ${counter} useEffect(() => setCount(count + 1), [count]); }`,
    memoized: `import {useMemo, useState, useEffect} from "react"; function App({page}) { ${counter} const filters = useMemo(() => ({ page }), [page]); useEffect(() => setCount(n=>n+1), [filters]); }`,
    module: `${imports} const filters = {}; function App() { ${counter} useEffect(() => setCount(n => n + 1), [filters]); }`,
    sharedObject: `${imports} const shared = {}; function App() { ${counter} useEffect(() => setCount(shared), [count]); }`,
    components: `${dashboard(pair, "useEffect(() => setB(a+1), [a]);")} function Other(){ ${pair} useEffect(() => setA(b+1), [b]); }`,
    mountUpdate: dashboard(counter, "useEffect(() => setCount(n => n + 1), []);"),
  };
  const cases = {
    same: "setCount(count);",
    batched: "setCount(count + 1); setCount(count);",
    cancelled: "setCount(n => n + 1); setCount(n => n - 1);",
    reassigned: "function refresh() { setCount(count + 1); } refresh = () => {}; refresh();",
    identity: "setCount(n => n);",
    zero: "setCount(count + 0);",
    conditional: "if (count > 10) { setCount(10); }",
    clampAfter: "setCount(n => n + 1); if (count >= 2) setCount(2);",
    cancelAfter: "setCount(count + 1); if (count < 1) return; setCount(count);",
    branch: "if (count < 10) setCount(count + 1);",
    early: "if (count >= 10) return; setCount(count + 1);",
    logical: "count < 10 && setCount(count + 1);",
    ternary: "setCount(n => n < 10 ? n + 1 : n);",
    guardedAsync: "load().then(res => { if (!cancelled) setCount(res.value); });",
    cleanup: "return () => setCount(count + 1);",
    callback: "unknown(() => setCount(count + 1));",
    subscriptionWithState: "store.subscribe(setCount);",
    external: "const sync = () => setCount(count + 1); store.subscribe(sync); return sync;",
    listenerWithState: 'window.addEventListener("online", () => setCount(count + 1));',
    uncalled: "function refresh() { setCount(count + 1); }",
    deferred: "external.then(() => setCount(count + 1));",
    generator: "function* update() { setCount(count + 1); } update();",
    shadowedParameter: "load().then(setCount => setCount(count + 1));",
    shadowedContinuation: "function read(setCount) { load().then(setCount); } read(log);",
    recursive: "function first() { second(); } function second() { first(); } first();",
    recursiveWrite: "function first() { setCount(n => n + 1); first(); } first();",
    twice: "function flip() { setCount(n => !n); } flip(); flip();",
  };
  const report = scanExamples({
    ...effects,
    ...Object.fromEntries(
      Object.entries(cases).map(([name, source]) => [
        name,
        dashboard(counter, `useEffect(() => { ${source} }, [count]);`),
      ]),
    ),
  });
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.reviews, []);
});
