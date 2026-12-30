import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse, type ParseError } from "jsonc-parser";

// Oxlint also accepts explicit -c paths with other extensions. These are the
// names the host actually searches for when invoked without -c.
export const oxlintConfigs = [
  ".oxlintrc.json",
  ".oxlintrc.jsonc",
  "oxlint.config.ts",
  "oxlint.config.mts",
];

export function oxlintConfig(root: string) {
  const configs = oxlintConfigs.filter((name) => existsSync(join(root, name)));

  if (configs.length > 1)
    throw new Error(`Keep a single Oxlint config in ${root}. Found ${configs.join(", ")}.`);

  return configs[0];
}

export function readJsonConfig(path: string) {
  const errors: ParseError[] = [];
  const data: unknown = parse(readFileSync(path, "utf8"), errors, { allowTrailingComma: true });

  if (errors.length) throw new Error(`Invalid JSON in ${path}.`);

  return data;
}
