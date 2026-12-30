import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const config = "bretelles.config.ts";

export function bunTests() {
  const version = spawnSync("bun", ["--no-install", "--version"], { encoding: "utf8" });
  const [major, minor] = (version.stdout ?? "").split(".").map(Number);
  const available = version.status === 0 && (major > 1 || (major === 1 && minor >= 5));
  const skip =
    !available && process.env.BRETELLES_TEST_BUN !== "1" && "Bun 1.5+ is required for native lint.";

  if (!skip) assert.ok(available, "Install Bun 1.5+ to run the Bun integration suite.");

  return { skip };
}

export function success(result) {
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

export function createConsumer(packages = [], { typescript = "7.1.2" } = {}) {
  const { npm_execpath: npm, BRETELLES_TEST_TARBALL: tarball } = process.env;
  assert.ok(npm && tarball, "Run this suite via npm run test:package.");
  const sandbox = mkdtempDisposableSync(join(tmpdir(), "bretelles consumer "));
  const cwd = realpathSync(sandbox.path);

  function run(args) {
    const result = spawnSync(process.execPath, args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_PATH: undefined },
      timeout: 90_000,
    });

    if (result.error) throw result.error;

    return result;
  }

  function write(path, content) {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  try {
    write(".gitignore", "node_modules/\n");
    write("package.json", JSON.stringify({ private: true, type: "module" }));
    success(
      run([
        npm,
        "install",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        "--prefer-offline",
        tarball,
        "@types/node@26.6.12",
        `typescript@${typescript}`,
        ...packages,
      ]),
    );
    const pkg = JSON.parse(readFileSync(join(cwd, "node_modules/bretelles/package.json"), "utf8"));
    function example(guide, fragment) {
      const markdown = readFileSync(join(cwd, "node_modules/bretelles", guide), "utf8");
      const samples = [...markdown.matchAll(/```ts\n([\s\S]*?)\n```/g)]
        .map((match) => match[1])
        .filter((code) => code.includes(fragment));
      assert.equal(samples.length, 1, `Expected one ${guide} example with ${fragment}`);

      return samples[0];
    }
    const bin = join("node_modules/bretelles", pkg.bin.bretelles);
    const cli = (...args) => run([bin, ...args]);
    const types = () => run(["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"]);
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          strict: true,
          skipLibCheck: false,
          exactOptionalPropertyTypes: true,
          module: "NodeNext",
          target: "ES2024",
          lib: ["ES2024", "ESNext.Disposable"],
          allowImportingTsExtensions: true,
          noEmit: true,
          types: ["node"],
          resolveJsonModule: true,
          allowJs: true,
        },
        include: ["*.ts", "src/**/*.ts"],
      }),
    );
    return { cwd, pkg, run, write, cli, types, example, [Symbol.dispose]: () => sandbox.remove() };
  } catch (error) {
    sandbox.remove();
    throw error;
  }
}

export function checkJson(app, { files, status = 0 }) {
  const result = app.cli("check", "--json", ...files);
  assert.equal(result.status, status, result.stderr + result.stdout);

  return JSON.parse(result.stdout);
}
