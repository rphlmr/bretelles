#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runChecker } from "../dist/cli-api.js";

const command = process.argv[2];
if (command === "presets") {
  const { showPresets } = await import("./presets.js");
  process.exitCode = showPresets(process.argv.slice(3));
} else if (command === "init") {
  const args = process.argv.slice(3);
  const react = args.includes("--react");
  const headless = args.includes("--headless");
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log("Usage: bretelles init [--headless] [--react]");
    console.log("  --headless  Keep business operations in src/features and UI code in hosts.");
    console.log(
      "  --react     Check React effect feedback cycles. Combine with --headless if needed.",
    );
  } else if (args.length !== Number(react) + Number(headless)) {
    console.error("Usage: bretelles init [--headless] [--react]");
    process.exitCode = 2;
  } else {
    const presets = [
      ...(headless ? ["headlessFeatures", "workflows"] : []),
      ...(react ? ["react"] : []),
    ];
    const calls = presets.map((name) => (name === "react" ? "react()" : `${name}({ under })`));
    const source = [
      'import { defineProject } from "bretelles";',
      ...(!headless ? ['import { maxParameters } from "bretelles/signatures";'] : []),
      ...(presets.length ? [`import { ${presets.join(", ")} } from "bretelles/presets";`] : []),
      "",
      ...(headless
        ? [
            "// Expose business operations through <feature>/*.public.ts. Keep UI bindings in hosts.",
            "// A workflow.public.ts entry marks a workflow. See node_modules/bretelles/PRESETS.md.",
            'const under = "src/features";',
            "",
          ]
        : []),
      ...(react
        ? [
            '// react() checks effect feedback. Use react({ effects: "forbid" }) to restrict imports.',
          ]
        : []),
      "export default defineProject({",
      ...(headless ? [] : ["  rules: [maxParameters({ max: 2 })],"]),
      ...(calls.length ? [`  presets: [${calls.join(", ")}],`] : []),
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
  console.error(
    "Usage: bretelles init [--headless] [--react], bretelles presets [name | extend] [--json] or bretelles check [options] [path ...]",
  );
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
