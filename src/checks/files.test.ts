import assert from "node:assert/strict";
import { test } from "node:test";
import { requireFiles, defineRules } from "../plugin.ts";
import { readProject } from "../index.ts";
import { visitPrograms } from "../../test/helpers/visits.ts";
import { createFixture } from "../testing.ts";

const rules = defineRules({
  pages: {
    guideline: "Add metadata and a post.",
    create: requireFiles({ in: "topics/*", files: ["meta.yml", "{post.md,article.mdx}"] }),
  },
});
const files = {
  "topics/a/meta.yml": "title: Article",
  "topics/a/article.mdx": "Hello",
  "topics/b/aside.md": "Index before the code file",
  "topics/b/index.ts": "export {};",
  "topics/b/other.ts": "export {};",
  "topics/b/post.md": "No metadata",
  "topics/ignored/post.md": "Ignored",
  "sample.ts": "example syntax only ???",
};

await test("A path-only scan checks all siblings in the selected folder and skips the compiler", () => {
  using fixture = createFixture({ files, from: "git" });

  for (const from of ["git", "filesystem"] as const) {
    const options = { root: fixture.root, from, pathsOnly: ["**"], exclude: ["topics/ignored/**"] };
    const project = readProject(options);
    const findings = visitPrograms(project, rules);
    assert.deepEqual([...project.files].toSorted(), [
      "sample.ts",
      "topics/a/article.mdx",
      "topics/a/meta.yml",
      "topics/b/aside.md",
      "topics/b/index.ts",
      "topics/b/other.ts",
      "topics/b/post.md",
    ]);
    assert.equal(project.modules.size, 0);
    assert.deepEqual(
      findings.map((f) => [f.at.file, f.message]),
      [["topics/b/index.ts", 'topics/b has no file matching "meta.yml".']],
    );
    assert.deepEqual(
      visitPrograms(readProject({ ...options, scope: ["topics/b/other.ts"] }), rules),
      findings,
    );
    assert.deepEqual(
      visitPrograms(readProject({ ...options, scope: ["topics/a/article.mdx"] }), rules),
      [],
    );
  }
});

await test("Path-only assets can coexist with parsed sources and cannot receive code overlays", () => {
  using app = createFixture({ files: { ...files, "sample.ts": "export const sample = 1;" } });
  const options = { pathsOnly: ["topics/**"], root: app.root };
  const project = readProject(options);
  assert.deepEqual(
    project.selectedModules.map((m) => m.file),
    ["sample.ts"],
  );
  assert.throws(
    () => readProject({ ...options, edits: { "topics/b/post.md": "text" } }),
    /edit|analy|source/i,
  );
});
