import assert from "node:assert/strict";
import { test } from "node:test";

import { makeRelays } from "../../test/cycles/fixture.ts";
import { makeProject } from "../../test/project/fixture.ts";

const relay = "shared/media.ts";
const groupBy = (file: string) => /^src\/features\/([^/]+)\//.exec(file)?.[1];
const grouping = { groupBy, followReexports: true };

await test("a selected relay can close a type cycle between groups with no file cycle", () => {
  using fixture = makeProject(makeRelays());
  const project = fixture.scan({ scope: [relay] });
  const groups = project.graph(grouping);
  assert.deepEqual(project.graph().cycles({ includeTypes: true }), []);
  assert.deepEqual(
    project.graph({ ...grouping, followReexports: false }).cycles({ includeTypes: true }),
    [],
  );
  assert.deepEqual(groups.cycles({ includeTypes: false }), []);
  assert.deepEqual(groups.ambiguous, []);
  const loops = groups.cycles({ includeTypes: true });
  assert.equal(loops.length, 1);
  assert.deepEqual(loops[0]?.path, ["notes", "sound", "notes"]);
  assert.deepEqual(loops[0]?.via, [relay]);
  assert.equal(loops[0]?.at.file, "src/features/notes/use.ts");
  assert.equal(loops[0]?.origin, "src/features/sound/contract.ts");
  assert.equal(loops[0]?.phase, "type");
  const unrelated = fixture.scan({ scope: ["src/features/video"] });
  assert.deepEqual(unrelated.graph(grouping).cycles({ includeTypes: true }), []);
});

await test("a multi-hop rename selects only the requested binding, ambiguous wildcard relays stay visible", () => {
  const sources = makeRelays();
  const use = "src/features/notes/use.ts";
  const renamed = 'import type { Track } from "../../../shared/export.js";';
  using fixture = makeProject({
    ...sources,
    [use]: renamed,
    "shared/export.ts": 'export type { Sound as Track } from "./media.js";',
  });
  const graph = fixture.scan().graph(grouping);
  assert.deepEqual(graph.ambiguous, []);
  assert.deepEqual(graph.cycles({ includeTypes: true })[0]?.via, ["shared/export.ts", relay]);
  assert.ok(!graph.edges.some((arc) => arc.end === "video"));
  const unresolved = fixture
    .scan({
      edits: {
        [relay]:
          'export * from "../src/features/sound/contract.js";\nexport * from "../src/features/video/contract.js";',
      },
    })
    .graph(grouping);
  assert.equal(unresolved.ambiguous[0]?.file, use);
  assert.equal(unresolved.ambiguous[0]?.via, relay);
  assert.deepEqual(unresolved.cycles({ includeTypes: true }), []);
});

await test("file cycles include self-imports, grouped cycles exclude internal edges and preserve a witness", () => {
  using fixture = makeProject({
    "src/features/a/use.ts": 'import "./use.js";\nimport "../b/model.js";',
    "src/features/a/model.ts": "export {};",
    "src/features/b/use.ts": 'import "../a/model.js";',
    "src/features/b/model.ts": "export {};",
  });
  const project = fixture.scan();
  const files = project.graph().cycles({ includeTypes: false });
  assert.deepEqual(
    files.map((item) => item.path),
    [["src/features/a/use.ts", "src/features/a/use.ts"]],
  );
  const groups = project.graph(grouping);
  assert.equal(groups.edges.length, 2);
  assert.equal(groups.cycles({ includeTypes: false }).length, 1);
  const cycle = groups.cycles({ includeTypes: false })[0];
  assert.deepEqual(cycle?.members, new Set(["a", "b"]));
  assert.equal(cycle?.phase, "runtime");
  assert.equal(cycle?.path[0], cycle?.path.at(-1));
  assert.throws(() => project.graph({ ...grouping, groupBy: () => "" }), /group name/);
});

await test("a scoped cycle retains the reporting import chosen by the full graph", () => {
  using fixture = makeProject({
    "src/a.ts": 'import "./b.js";',
    "src/b.ts": 'import "./a.js";',
  });
  const [whole] = fixture.scan().graph().cycles({ includeTypes: true });
  assert.ok(whole);
  const target = whole.at.file === "src/a.ts" ? "src/b.ts" : "src/a.ts";
  const [local] = fixture
    .scan({ scope: [target] })
    .graph()
    .cycles({ includeTypes: true });
  assert.deepEqual(local?.at, whole.at);
  assert.deepEqual(local?.path, whole.path);
  assert.equal(local?.relatedFile, target);
});
