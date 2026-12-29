import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let artifacts;

// Pack once in the parent. Every test file gets its own project and installation.
export function globalSetup() {
  const npm = process.env.npm_execpath;
  assert.ok(npm, "Use npm run test:package.");
  artifacts = mkdtempDisposableSync(join(tmpdir(), "bretelles artifacts "));

  try {
    const output = execFileSync(
      process.execPath,
      [npm, "pack", "--silent", "--pack-destination", artifacts.path],
      {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      },
    );
    const tarball = output.trim().split("\n").at(-1);
    assert.match(tarball, /^bretelles-[\d.]+\.tgz$/);
    process.env.BRETELLES_TEST_TARBALL = join(artifacts.path, tarball);
  } catch (error) {
    artifacts.remove();
    throw error;
  }
}

export function globalTeardown() {
  artifacts?.remove();
}
