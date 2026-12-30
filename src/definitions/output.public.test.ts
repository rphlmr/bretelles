import assert from "node:assert/strict";
import { test } from "node:test";
import { capture, maxResponseBytes } from "./output.public.ts";

await test("command output preserves split UTF-8, NUL paths and CRLF across read blocks", () => {
  const command = { program: process.execPath, root: process.cwd(), env: process.env };
  using git = capture({
    ...command,
    args: ["-e", String.raw`process.stdout.write("a".repeat(65535) + "📎.ts\0one\ntwo.ts\0")`],
  });
  assert.equal(git.status, 0, git.stderr);
  assert.deepEqual([...git.records("\0")], [`${"a".repeat(65535)}📎.ts`, "one\ntwo.ts"]);

  using lint = capture({
    ...command,
    args: ["-e", String.raw`process.stdout.write("b".repeat(65535) + "\r\nend.ts")`],
  });
  assert.equal(lint.status, 0, lint.stderr);
  assert.deepEqual([...lint.records("\n")], ["b".repeat(65535), "end.ts"]);
});

await test("oversized reports fail with advice before reading a partial result", () => {
  using report = capture({
    program: process.execPath,
    root: process.cwd(),
    env: process.env,
    // Set the logical file size without generating or reading hundreds of MiB.
    args: ["-e", `require("node:fs").ftruncateSync(1, ${maxResponseBytes + 1})`],
  });
  assert.equal(report.status, 0, report.stderr);
  assert.throws(
    () => report.text("Oxlint"),
    /Oxlint produced 257 MiB, above the 256 MiB limit\. Check fewer files.*No partial results/,
  );
});
