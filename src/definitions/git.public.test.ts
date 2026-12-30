import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { createFixture } from "../testing.ts";
import { listGitFiles } from "./git.public.ts";

await test("large Git inventories keep tracked and unignored sources after filtering assets", () => {
  using app = createFixture({
    from: "git",
    files: {
      ".gitignore": "ignored.js\n",
      "ignored.js": "export {};",
      "src/tracked.ts": "export {};",
      "src/café.ts": "export {};",
    },
  });
  const cwd = app.root;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const oid = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd,
    env,
    input: "",
    encoding: "utf8",
  }).trim();
  // Populate the index without writing thousands of fixtures to disk.
  const prefix = "assets/".repeat(100);
  const rows = Array.from({ length: 12_000 }, (_, i) => `100644 ${oid}\t${prefix}${i}.md\0`);
  rows.push(`100644 ${oid}\tsrc/tracked.ts\0`);
  execFileSync("git", ["update-index", "-z", "--index-info"], { cwd, env, input: rows.join("") });

  assert.deepEqual(listGitFiles({ root: cwd }).toSorted(), ["src/café.ts", "src/tracked.ts"]);
});
