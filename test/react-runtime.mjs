// Executed inside the disposable tarball consumer with the development React DOM build.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { act, createElement, Profiler, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { defineProject } from "bretelles";
import { react } from "bretelles/presets";
import { createFixture } from "bretelles/testing";

const dom = new JSDOM("<main></main>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const container = document.querySelector("main");
const project = defineProject({ presets: [react()] });
const limit = 6;

/** Scan the same function that React executes. Only the harness owns the commit limit. */
async function exercise(declaration, { props = {}, strict = false, expected = "clean", run }) {
  const source = `import { useState, useEffect, useCallback, useReducer } from "react";\nexport default ${declaration}`;
  using fixture = createFixture({ files: { "component.mjs": source }, dependencies: ["react"] });
  const { default: Component } = await import(
    pathToFileURL(join(fixture.root, "component.mjs")).href
  );
  const report = project.inspect({ root: fixture.root });
  assert.deepEqual(
    report.issues.map((i) => i.code),
    expected === "issue" ? ["effect_cycle"] : [],
  );
  assert.deepEqual(
    report.reviews.map((i) => i.code),
    expected === "review" ? ["effect_cycle"] : [],
  );

  const root = createRoot(container);
  const commits = [];
  function Bounded({ input }) {
    const [active, setActive] = useState(true);
    function onRender() {
      commits.push(container.textContent);
      assert.ok(commits.length <= limit);
      if (commits.length === limit) setActive(false);
    }
    return (
      active &&
      createElement(Profiler, { id: Component.name, onRender }, createElement(Component, input))
    );
  }
  async function render(input) {
    const child = createElement(Bounded, { input });
    await act(() => root.render(strict ? createElement(StrictMode, null, child) : child));
  }
  try {
    await render(props);
    await run({ commits, render });
  } finally {
    await act(() => root.unmount());
  }
}

const Initialize = `function Initialize() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return String(ready);
}`;

const Normalize = `function Normalize() {
  const [name, setName] = useState(" Ada ");
  useEffect(() => setName(name.trim()), [name]);
  return name;
}`;

const Clamp = `function Clamp() {
  const [count, setCount] = useState(11);
  useEffect(() => {
    if (count > 10) setCount(10);
  }, [count]);
  return String(count);
}`;

const Counter = `function Counter() {
  const [count, setCount] = useState(0);
  useEffect(() => setCount(count + 1), [count]);
  return String(count);
}`;

function memoizedCounter(update, deps) {
  return `function MemoizedCounter() {
    const [count, setCount] = useState(0);
    const next = useCallback(() => setCount(${update}), []);
    useEffect(() => next(), [${deps}]);
    return String(count);
  }`;
}

function reducerCounter(reducer) {
  return `function ReducerCounter() {
    const [count, dispatch] = useReducer(${reducer}, 0);
    useEffect(() => dispatch(), [count]);
    return String(count);
  }`;
}

const Copy = `function Copy({ initial }) {
  const [a, setA] = useState(0);
  const [b, setB] = useState(initial);
  useEffect(() => setB(a), [a]);
  useEffect(() => setA(b), [b]);
  return [a, b].join(",");
}`;

const Dashboard = `function Dashboard() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  useEffect(() => setB(a + 1), [a]);
  useEffect(() => setA(b + 1), [b]);
  return [a, b].join(",");
}`;

const EveryCommit = `function EveryCommit() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(1);
  useEffect(() => setA(b + 1));
  useEffect(() => setB(a + 1));
  return [a, b].join(",");
}`;

const Inverse = `function Inverse() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(1);
  useEffect(() => setA(b - 1), [b]);
  useEffect(() => setB(a + 1), [a]);
  return [a, b].join(",");
}`;

const Balance = `function Balance() {
  const [count, setCount] = useState(0);
  useEffect(() => setCount(n => n + 1), [count]);
  useEffect(() => setCount(n => n - 1), [count]);
  return String(count);
}`;

const ClampAfter = `function ClampAfter() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(n => n + 1);
    if (count >= 2) setCount(2);
  }, [count]);
  return String(count);
}`;

const Subscriber = `function Subscriber({ store }) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    const unsubscribe = store.subscribe(setValue);
    return unsubscribe;
  }, [store]);
  return String(value);
}`;

const requests = [];
function fetchMetrics(range) {
  const { promise, resolve } = Promise.withResolvers();
  requests.push({ range, resolve });
  return promise;
}

const Metrics = `function Metrics({ range, fetchMetrics }) {
  const [metrics, setMetrics] = useState([]);
  useEffect(() => {
    fetchMetrics(range).then((res) => setMetrics(res.data));
  }, [range, metrics]);
  return String(metrics.length);
}`;

const Independent = `function Independent({ range, fetchMetrics }) {
  const [metrics, setMetrics] = useState([]);
  useEffect(() => {
    fetchMetrics(range).then((res) => setMetrics(res.data));
  }, [range]);
  return String(metrics.length);
}`;

const Filters = `function Filters({ page }) {
  const [results, setResults] = useState([]);
  const filters = { page };
  useEffect(() => setResults([]), [filters]);
  return String(results.length);
}`;

function trace(...expected) {
  return ({ commits }) => assert.deepEqual(commits, expected);
}

function settles(...expected) {
  return ({ commits }) => {
    // A same-value bailout can still commit the surrounding Profiler once.
    assert.ok(commits.length < limit);
    assert.deepEqual(
      commits.filter((value, i) => value !== commits[i - 1]),
      expected,
    );
  };
}

await exercise(Initialize, { run: trace("false", "true") });
await exercise(Normalize, { run: settles(" Ada ", "Ada") });
await exercise(Clamp, { run: trace("11", "10") });
await exercise(ClampAfter, { run: settles("0", "1", "2") });
const increasing = { expected: "issue", run: trace("0", "1", "2", "3", "4", "5") };
await exercise(Counter, increasing);
await exercise(memoizedCounter("n => n + 1", "count, next"), increasing);
await exercise(memoizedCounter("count + 1", "count, next"), { run: settles("0", "1") });
await exercise(memoizedCounter("n => n + 1", "next"), { run: settles("0", "1") });
await exercise(reducerCounter("n => n + 1"), increasing);
await exercise(reducerCounter("n => n"), { run: settles("0") });
await exercise(reducerCounter("n => Math.min(n + 1, 2)"), { run: settles("0", "1", "2") });
await exercise(Dashboard, {
  expected: "issue",
  run: trace("0,0", "1,1", "2,2", "3,3", "4,4", "5,5"),
});
await exercise(EveryCommit, {
  expected: "issue",
  run: trace("0,1", "2,1", "2,3", "4,3", "4,5", "6,5"),
});
await exercise(Inverse, { expected: "review", run: settles("0,1") });
await exercise(Balance, { expected: "review", run: settles("0") });
await exercise(Filters, {
  props: { page: 1 },
  expected: "review",
  run: trace("0", "0", "0", "0", "0", "0"),
});
await exercise(Copy, { props: { initial: 0 }, expected: "review", run: trace("0,0") });
await exercise(Copy, {
  props: { initial: 1 },
  expected: "review",
  run: trace("0,1", "1,0", "0,1", "1,0", "0,1", "1,0"),
});

let setups = 0;
const listeners = new Set();
const store = {
  subscribe(handler) {
    setups++;
    listeners.add(handler);
    return () => listeners.delete(handler);
  },
};
await exercise(Subscriber, {
  strict: true,
  props: { store },
  async run() {
    assert.equal(setups, 2);
    assert.equal(listeners.size, 1);
    for (const value of [1, 2]) {
      await act(() => {
        for (const notify of listeners) notify(value);
      });
      assert.equal(container.textContent, String(value));
    }
    assert.equal(setups, 2);
  },
});
assert.equal(listeners.size, 0);

async function respond(range, data) {
  assert.equal(requests.length, 1);
  const request = requests.shift();
  assert.equal(request.range, range);
  await act(async () => request.resolve({ data }));
}
await exercise(Independent, {
  props: { range: "week", fetchMetrics },
  async run({ render }) {
    await respond("week", [1]);
    assert.equal(requests.length, 0);
    await render({ range: "month", fetchMetrics });
    await respond("month", [1, 2]);
    assert.equal(container.textContent, "2");
    assert.equal(requests.length, 0);
  },
});
// Reusing the exact same response object permits a bailout. Fresh arrays keep retriggering.
await exercise(Metrics, {
  props: { range: "week", fetchMetrics },
  expected: "review",
  async run({ commits }) {
    const data = [1];
    await respond("week", data);
    await respond("week", data);
    assert.equal(requests.length, 0);
    settles("0", "1")({ commits });
  },
});
await exercise(Metrics, {
  props: { range: "week", fetchMetrics },
  expected: "review",
  async run({ commits }) {
    for (let i = 1; i < limit; i++) await respond("week", Array.from({ length: i }));
    assert.deepEqual(commits, ["0", "1", "2", "3", "4", "5"]);
  },
});
dom.window.close();
