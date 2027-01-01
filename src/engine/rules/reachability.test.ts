import assert from "node:assert/strict";
import { it } from "node:test";

import type { ModuleFacts, Source } from "../model/contract.ts";
import { checkReachableImports } from "./reachability.public.ts";

function fixture() {
  const sources = new Map<string, Source>();
  const modules = new Map<string, ModuleFacts>();
  function link(file: string, targets: readonly string[]) {
    sources.set(file, {
      file,
      role: "internal",
      composition: null,
      owner: null,
      workspace: null,
      usage: "production",
    });
    modules.set(file, {
      file,
      dependencies: targets.map((target, line) => ({
        file,
        target,
        line: line + 1,
        column: 1,
        specifier: target,
        phase: "runtime",
        resolution: "source",
        selections: [],
      })),
      declarations: new Set(),
      aliases: [],
      forwards: [],
      computed: [],
    });
  }
  return { sources, modules, link };
}

await it("walks long shared chains iteratively and evaluates a terminal selector once per edge per rule", () => {
  const { sources, modules, link } = fixture();
  const depth = 12_000;
  link("a", ["0"]);
  link("b", ["0"]);
  for (let i = 0; i < depth; i++) link(String(i), [String(i + 1)]);
  link(String(depth), ["0"]);
  const selected = new Set(["a", "b"]);
  let calls = 0;
  const results = [
    ...checkReachableImports({ sources, modules, selected }, [
      {
        ruleId: "deep",
        from: (source) => selected.has(source.file),
        traversal: "runtime",
        target: ({ to }) => {
          calls++;
          return to?.file === String(depth);
        },
        message: "Use the port.",
      },
    ]),
  ];
  assert.deepEqual(
    results.map(({ file, route }) => [file, route.length, route.at(-1)]),
    [
      ["a", depth + 2, String(depth)],
      ["b", depth + 2, String(depth)],
    ],
  );
  assert.equal(calls, modules.size);
});

await it("filters a long chain with many matches before reconstructing paths", () => {
  const { sources, modules, link } = fixture();
  const depth = 1_024;
  for (let i = 0; i < depth; i++) link(String(i), [String(i + 1)]);
  link(String(depth), []);
  let probes = 0;
  class Scope extends Set<string> {
    override has(file: string) {
      probes++;
      return super.has(file);
    }
  }
  const selected = new Scope([String(depth - 1)]);
  const results = [
    ...checkReachableImports({ sources, modules, selected }, [
      {
        ruleId: "scope",
        from: ({ file }) => file === "0",
        target: () => true,
        traversal: "runtime",
        message: "Use the port.",
      },
    ]),
  ];
  assert.deepEqual(
    results.map(({ target }) => target),
    [String(depth - 1), String(depth)],
  );
  assert.ok(probes < 4 * depth, `Rechecked the scope ${probes} times for ${depth} edges.`);
});

await it("chooses the same shortest witness in every four-module graph, including reversed duplicates", () => {
  // These are all simple paths from a to d, in order of length and then canonical path.
  const paths = ["ad", "abd", "acd", "abcd", "acbd"];
  const files = ["a", "b", "c", "d"];
  const edges = files.flatMap((from) =>
    files.filter((to) => to !== from).map((to) => `${from}${to}`),
  );
  const selected = new Set(files);
  for (let mask = 0; mask < 2 ** edges.length; mask++) {
    const chosen = new Set(edges.filter((_, index) => mask & (1 << index)));
    const expected = paths.find((path) =>
      Array.from(path.slice(1)).every((to, index) => chosen.has(`${path[index]}${to}`)),
    );
    for (const order of [files, files.toReversed()]) {
      const { link, sources, modules } = fixture();
      for (const file of order) {
        const targets = order.filter((to) => chosen.has(`${file}${to}`));
        link(file, [...targets, ...targets]);
      }
      const result = [
        ...checkReachableImports({ sources, modules, selected }, [
          {
            ruleId: "test",
            from: ({ file }) => file === "a",
            target: "d",
            traversal: "all",
            message: "Use the port.",
          },
        ]),
      ];
      assert.deepEqual(
        result.map((issue) => issue.route.join("")),
        expected ? [expected] : [],
      );
    }
  }
});
