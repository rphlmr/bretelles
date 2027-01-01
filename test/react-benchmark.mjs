// Run with a built checkout, e.g. node test/react-benchmark.mjs ../bretelles-before
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dist = (name) => pathToFileURL(resolve(process.argv[2] ?? ".", "dist", name)).href;
const { defineProject } = await import(dist("index.js"));
const { react } = await import(dist("presets.js"));
const { createFixture } = await import(dist("testing.js"));
const project = defineProject({ presets: [react()] });

function panels(dependencies) {
  return Array.from(
    { length: 300 },
    (_, i) =>
      `import { useState, useEffect } from "react";
    export function Panel${i}({ range }) {
      const [results, setResults] = useState([]);
      const [busy, setBusy] = useState(false);
      useEffect(() => {
        fetchData(range).then(res => { setResults(res.data); setBusy(false); });
      }, [${dependencies}]);
      return <div>{busy ? null : results.length}</div>;
    }`,
  );
}

const ids = Array.from({ length: 1000 }, (_, i) => i);
const workloads = {
  plain: Array.from({ length: 300 }, (_, i) => `export function sum${i}(a, b) { return a + b; }`),
  independent: panels("range"),
  feedback: panels("range, results"),
  ring: [
    `import { useState, useEffect } from "react";
    export function Ring() {
      ${ids.map((i) => `const [x${i}, s${i}] = useState(0);`).join("\n")}
      ${ids.map((i) => `useEffect(() => s${(i + 1) % ids.length}(x${i} + 1), [x${i}]);`).join("\n")}
      return null;
    }`,
  ],
};

for (const [workload, sources] of Object.entries(workloads)) {
  const files = Object.fromEntries(sources.map((source, i) => [`f${i}.tsx`, source]));
  using fixture = createFixture({ files });
  for (const scope of sources.length > 1 ? [undefined, ["f0.tsx"]] : [undefined]) {
    const options = { root: fixture.root, ...(scope && { scope }) };
    const times = [];
    let report;
    for (let i = 0; i < 9; i++) {
      const start = performance.now();
      report = project.inspect(options);
      if (i >= 2) times.push(performance.now() - start);
    }
    console.log(
      JSON.stringify({
        workload,
        selected: report.selected.length,
        issues: report.issues.length,
        reviews: report.reviews.length,
        medianMs: Number(times.toSorted((a, b) => a - b)[3].toFixed(1)),
      }),
    );
  }
}
