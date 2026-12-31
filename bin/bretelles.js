#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runChecker } from "../dist/cli-api.js";

const command = process.argv[2];
if (command === "init") {
  const react = process.argv[3] === "--react";
  if (process.argv.length !== (react ? 4 : 3)) {
    console.error("Usage: bretelles init [--react]");
    process.exitCode = 2;
  } else {
    const source = [
      'import { defineProject } from "bretelles";',
      'import { maxParameters } from "bretelles/signatures";',
      ...(react ? ['import { react } from "bretelles/presets";'] : []),
      "",
      "export default defineProject({",
      "  rules: [maxParameters({ max: 2 })],",
      ...(react ? ["  presets: [react()],"] : []),
      "});",
      "",
    ].join("\n");
    try {
      writeFileSync("bretelles.config.ts", source, { flag: "wx" });
      console.log(
        "Created bretelles.config.ts. Run bretelles check --discover and add bretelles check to your normal check.",
      );
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
} else if (command !== "check" && command !== "--help" && command !== "-h") {
  console.error("Usage: bretelles check [options] [path ...]");
  process.exitCode = 2;
} else {
  if (command === "check") process.argv.splice(2, 1);
  // Only load the trusted caller's policy, even when --root points at another checkout.
  const config = pathToFileURL(resolve("bretelles.config.ts")).href;
  process.exitCode = await runChecker({
    project: async () => {
      const policy = await import(config);
      if (typeof policy.default?.inspect !== "function")
        throw new Error("Export default defineProject(...) from bretelles.config.ts.");
      return policy;
    },
    configName: "bretelles.config.ts",
  });
}
