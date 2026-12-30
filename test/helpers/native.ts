import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createFixture } from "../../src/testing.ts";

const programs = {
  eslint: "eslint/bin/eslint.js",
  oxlint: "oxlint/bin/oxlint",
  bun: ".bin/bun",
};

// A second lint invocation fails the test. Bun also probes the version before linting.
export function nativeFixture(input: {
  program: keyof typeof programs;
  output: unknown;
  status?: number;
  version?: string;
  inventory?: readonly string[];
  files?: Record<string, string>;
}) {
  const entry = programs[input.program];
  const program = `node_modules/${entry}`;
  const manifest = `node_modules/${entry.split("/bin/")[0]}/package.json`;
  const fixture = createFixture({
    files: {
      ...input.files,
      ...(input.program !== "bun" && { [manifest]: JSON.stringify({ type: "module" }) }),
      [program]: [
        "#!/usr/bin/env node",
        input.program === "bun"
          ? 'const {writeFileSync} = require("node:fs");'
          : 'import {writeFileSync} from "node:fs";',
        `if (process.argv.includes("--version")) console.log(${JSON.stringify(input.version ?? "1.5.0")});`,
        ...(input.inventory
          ? [
              `else if (process.argv.includes("--debug=files") || process.argv.includes("--list-files")) console.log(${JSON.stringify(input.inventory.join("\n"))});`,
            ]
          : []),
        "else {",
        'writeFileSync("arguments",JSON.stringify(process.argv.slice(2)),{flag:"wx"});',
        `console.log(${JSON.stringify(JSON.stringify(input.output))});`,
        `process.exitCode = ${input.status ?? 0};`,
        "}",
      ].join("\n"),
    },
  });

  if (input.program === "bun") chmodSync(join(fixture.root, program), 0o755);

  return {
    ...fixture,
    args: (): string[] => JSON.parse(readFileSync(join(fixture.root, "arguments"), "utf8")),
  };
}
