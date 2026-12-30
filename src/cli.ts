#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { nodeEnvironment } from "./definitions/node.public.ts";
import { runChecker } from "./command.ts";
import { oxlintConfig } from "./definitions/oxlint-config.public.ts";
import { standaloneConfigs } from "./definitions/contract.public.ts";

function runWithNode(args: string[]) {
  if (!process.env.BRETELLES_NODE_REEXEC) {
    const child = spawnSync("node", [fileURLToPath(import.meta.url), ...args], {
      stdio: "inherit",
      env: { ...nodeEnvironment(), BRETELLES_NODE_REEXEC: "1" },
    });

    if (!child.error) return child.status ?? 2;
  }

  console.error("Bretelles requires Node.js 24.24+ on PATH. Run bun run without --bun.");

  return 2;
}

function run(args: string[]) {
  // Only the calling project can supply executable configuration, even with --root.
  const standalone = standaloneConfigs.filter((file) => existsSync(file));

  return runChecker({
    args,
    async load() {
      if (standalone.length > 1)
        throw new Error(`Keep a single Bretelles config. Found ${standalone.join(", ")}.`);

      const configFile = standalone[0] ?? oxlintConfig(process.cwd());

      if (!configFile?.endsWith("ts"))
        throw new Error(
          'Add bretelles.config.ts or bretelles.config.mts, or export a named "bretelles" config from oxlint.config.ts or oxlint.config.mts.',
        );

      const config = await import(pathToFileURL(resolve(configFile)).href);

      if (standalone.length) return config.default;

      if (!Object.hasOwn(config, "bretelles"))
        throw new Error(
          `Missing "bretelles" export in ${configFile}. Use \`export const bretelles = defineBretelles({ linters: [...] })\` or add bretelles.config.ts.`,
        );

      return config.bretelles;
    },
  });
}

const args = process.argv.slice(2);
process.exitCode = process.versions.bun ? runWithNode(args) : await run(args);
