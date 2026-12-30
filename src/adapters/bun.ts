import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import * as z from "zod";

import type { Linter } from "../linters.ts";
import {
  createLinter,
  warningPolicy,
  pluginOptions,
  type Context,
  type PluginFlags,
  type Rules,
} from "../linters/adapter.public.ts";
import { unconfirmedRules, type FlatNames } from "../linters/flat.public.ts";
import { eslintReport } from "../linters/eslint-report.public.ts";
import { oxlintReport } from "../linters/oxlint-report.public.ts";
import { canonical } from "../linters/oxlint-rules.public.ts";

interface Flags extends PluginFlags {
  /** Select an installed config format explicitly. Omit to use Bun's own configuration discovery. */
  readonly flavor?: "oxlint" | "eslint";
}

const label = "Bun";
const settings = pluginOptions.extend({ flavor: z.enum(["oxlint", "eslint"]).exactOptional() });
/** Explicit rule names from a typed Oxlint or ESLint configuration. */
export type BunRuleName<C> = FlatNames<C>;

// Older Bun releases treat "lint" as a project script, even with --no-script.
function checkBun({ root, env }: Context) {
  const version = execFileSync("bun", ["--no-install", "--version"], {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
  const [major = 0, minor = 0] = version.split(".").map(Number);

  if (!(major > 1 || (major === 1 && minor >= 5)))
    throw new Error(`Bun lint requires Bun 1.5 or later. Found ${version}.`);
}

/**
 * Run native Bun lint (1.5+) without installing dependencies or invoking a package script.
 * @param rules Project guidelines keyed by native rule name. A guideline takes precedence over native advice.
 * @param flags Optional execution flags. Keep activation and thresholds in the native config.
 * @example bun({ "no-console": { guideline: "Use the logger." } }, { flavor: "eslint" })
 */
export function bun<C extends object = object>(
  rules?: Rules<BunRuleName<NoInfer<C>>>,
  flags: Flags = {},
): Linter {
  const parsed = settings.parse(flags);
  const { flavor } = parsed;
  const warnings = warningPolicy(parsed, ["--max-warnings=0"]);
  const args = ["--no-install", "lint", "--no-script", ...(flavor ? [`--flavor=${flavor}`] : [])];

  return createLinter({
    label,
    files: parsed.files,
    warnings,
    rules: rules === undefined ? {} : rules,
    engine: "bun",
    strictArgs: ["--no-inline-config"],
    flavor,
    unconfirmed(context) {
      const { files } = context.report;

      // The ESLint format resolves settings per file. The Oxlint format contains
      // root settings and overrides, but needs a file in the project for config lookup.
      if (files && files.length !== 1) return [];

      return unconfirmedRules({
        ...context,
        program: "bun",
        args: [...args, `--print-config=${files?.[0] ?? "bretelles.config.ts"}`],
        ...(!files && { canonical }),
      });
    },
    checkRuntime: checkBun,
    warningFromStderr(stderr) {
      const message = /^warn: (Skipped \d+ rules? that needs? type information)/m.exec(stderr)?.[1];
      return message && `${message}. Run bretelles discover to check rule activation.`;
    },
    inspectTypes: ({ root, files }) => ({
      program: "bun",
      args: [...args, "--doctor", "--format=json", ...files.map((file) => resolve(root, file))],
    }),
    printConfig: ({ file }) => ({ program: "bun", args: [...args, `--print-config=${file}`] }),
    command() {
      return {
        program: "bun",
        args: [...args, "--format=json", ...warnings.args],
      };
    },
    listFiles: () => ({ program: "bun", args: [...args, "--list-files"] }),
    decode: (input, root) =>
      Array.isArray(input) ? eslintReport(input, root) : oxlintReport(input, root),
  });
}
