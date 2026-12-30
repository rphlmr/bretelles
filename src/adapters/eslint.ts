import * as z from "zod";

import type { Linter } from "../linters.ts";
import {
  createLinter,
  warningPolicy,
  localCommand,
  pluginOptions,
  type PluginFlags,
  type Rules,
} from "../linters/adapter.public.ts";
import type { FlatNames } from "../linters/flat.public.ts";
import { unconfirmedRules } from "../linters/eslint-config.public.ts";
import { eslintReport } from "../linters/eslint-report.public.ts";

interface Flags extends PluginFlags {
  /** Set true to load a TypeScript flat config with Node's native type stripping. Defaults to false. */
  readonly nativeTypeScript?: boolean;
}

const label = "ESLint";
const binary = { label, package: "eslint", entry: "bin/eslint.js" };
const settings = pluginOptions.extend({
  nativeTypeScript: z.boolean().exactOptional(),
});
/** Declared ESLint rules, excluding literal off settings unless another entry enables them. */
export type ESLintRuleName<C> = FlatNames<C>;

/**
 * Run the project's ESLint flat config. Provide its type for completion across all config entries.
 * @param rules Project guidelines keyed by native rule name. A guideline takes precedence over native advice.
 * @param flags Optional execution flags. Keep activation and thresholds in the native config.
 * @example eslint({ "max-params": { guideline: "Pass an object with named properties." } })
 */
export function eslint<C extends readonly object[] = readonly object[]>(
  rules?: Rules<ESLintRuleName<NoInfer<C>>>,
  flags: Flags = {},
): Linter {
  const parsed = settings.parse(flags);
  const { nativeTypeScript } = parsed;
  const warnings = warningPolicy(parsed, ["--max-warnings", "0"]);
  const loader = nativeTypeScript ? ["unstable_native_nodejs_ts_config"] : [];

  return createLinter({
    label,
    files: parsed.files,
    warnings,
    rules: rules === undefined ? {} : rules,
    engine: "eslint",
    strictArgs: ["--no-inline-config"],
    eslintFlags: loader,
    unconfirmed(context) {
      const { files } = context.report;

      if (!files) return [];

      return unconfirmedRules(context, { files, names: [...context.unresolved], flags: loader });
    },
    command: localCommand({
      ...binary,
      args: ["--format", "json", ...loader.flatMap((flag) => ["--flag", flag]), ...warnings.args],
    }),
    skipIgnoredArgs: ["--no-warn-ignored"],
    decode: eslintReport,
  });
}
