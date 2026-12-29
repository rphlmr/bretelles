import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import * as z from "zod";

import type { Context } from "./adapter.public.ts";

const Request = z.object({
  files: z.array(z.string()),
  names: z.array(z.string()),
  flags: z.array(z.string()),
});

interface ProjectESLint {
  calculateConfigForFile(file: string): Promise<{ rules?: Record<string, unknown> } | undefined>;
}

// Use a single native config loader for the files ESLint actually checked. A single
// --print-config result would miss overrides, and one CLI call per file is expensive.
if (import.meta.main) {
  const { files, names, flags } = Request.parse(JSON.parse(readFileSync(0, "utf8")));
  const { ESLint }: { ESLint: new (options: { flags: string[] }) => ProjectESLint } = createRequire(
    resolve("package.json"),
  )("eslint");
  const eslint = new ESLint({ flags });
  const pending = new Set(names);

  for (const file of files) {
    const config = await eslint.calculateConfigForFile(file);

    for (const name of pending) {
      // ESLint normalizes severities to [0 | 1 | 2, ...options].
      const entry = config?.rules?.[name];

      if (Array.isArray(entry) && (entry[0] === 1 || entry[0] === 2)) pending.delete(name);
    }

    if (!pending.size) break;
  }

  console.log(JSON.stringify([...pending]));
}

export function unconfirmedRules(context: Context, input: z.input<typeof Request>) {
  const output = execFileSync(process.execPath, [import.meta.filename], {
    cwd: context.root,
    env: context.env,
    input: JSON.stringify(input),
    encoding: "utf8",
    stdio: "pipe",
  });
  return z.array(z.string()).parse(JSON.parse(output));
}
