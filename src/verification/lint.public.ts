import assert from "node:assert/strict";
import { existsSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import * as z from "zod";

import { SourceFileSchema } from "../definitions/contract.public.ts";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { FixturePathSchema, RootSchema, localFile, runNode, writeFile } from "./fixtures.ts";

const FileSchema = FixturePathSchema.pipe(SourceFileSchema);
const OptionsSchema = z.strictObject({
  root: RootSchema,
  config: FixturePathSchema.exactOptional(),
  files: z
    .record(z.string(), z.string())
    .refine((value) => Object.keys(value).length > 0, "Provide a lint fixture."),
  errors: z
    .array(
      z.strictObject({
        file: FileSchema,
        code: z.string().min(1),
        help: z.string().min(1).exactOptional(),
      }),
    )
    .readonly(),
});

const ReportSchema = z.object({
  number_of_files: z.number(),
  diagnostics: z.array(
    z.object({
      filename: z.string(),
      severity: z.literal("error"),
      code: z.string(),
      help: z.string().nullish(),
    }),
  ),
});

interface Options {
  /** Trusted checkout with Oxlint installed. Defaults to the current working directory. */
  readonly root?: string;
  /** Native configuration path. Omit to discover oxlint.config.ts or .oxlintrc.json. */
  readonly config?: string;
  /** Fixture paths and contents checked in the same native lint pass. */
  readonly files: Readonly<Record<string, string>>;
  /** Exact expected native errors. An empty array expects a clean run. */
  readonly errors: readonly {
    readonly file: string;
    /** Native Oxlint diagnostic identifier, including the plugin. */
    readonly code: string;
    /** Optional substring of Oxlint's own help text. Project guidelines are tested separately. */
    readonly help?: string;
  }[];
}

function defaultConfig(root: string) {
  const hasTypescript = existsSync(join(root, "oxlint.config.ts"));

  if (hasTypescript && existsSync(join(root, ".oxlintrc.json")))
    throw new Error("Keep a single Oxlint config or specify the file to verify.");

  return hasTypescript ? "oxlint.config.ts" : ".oxlintrc.json";
}

/** Check the project's own Oxlint configuration against positive and negative files together. */
export function verifyLint(input: Options) {
  const { config, files, errors, root: project } = parseDefinition(OptionsSchema, input);

  for (const file of Object.keys(files)) {
    parseDefinition(FileSchema, file);
  }

  for (const expected of errors) {
    if (!Object.hasOwn(files, expected.file)) {
      throw new Error(`Expected lint location "${expected.file}" has no fixture file.`);
    }
  }

  const root = realpathSync(project);
  const manifest = createRequire(join(root, "package.json")).resolve("oxlint/package.json");
  const lint = join(dirname(manifest), "bin/oxlint");
  using folder = mkdtempDisposableSync(join(tmpdir(), "architecture-lint-"));
  const directory = realpathSync(folder.path);

  for (const [file, text] of Object.entries(files)) {
    writeFile(join(directory, file), text);
  }

  const stdout = runNode({
    root,
    args: [
      lint,
      "--config",
      localFile(root, config ?? defaultConfig(root)),
      "--format",
      "json",
      "--quiet",
      "--disable-nested-config",
      directory,
    ],
    exit: errors.length ? 1 : 0,
    searchPath: [join(root, "node_modules/.bin"), process.env.PATH].filter(Boolean).join(delimiter),
  });

  if (!stdout.trimStart().startsWith("{")) {
    throw new Error(`Oxlint did not return a JSON report. ${stdout.trim()}`);
  }

  const report = parseDefinition(ReportSchema, JSON.parse(stdout));
  assert.equal(report.number_of_files, Object.keys(files).length, "Oxlint skipped a fixture file.");
  const unmatched = report.diagnostics.map(({ filename, code, help }) => ({
    file: relative(directory, resolve(root, filename)).split(sep).join("/"),
    code,
    help,
  }));

  for (const expected of errors.toSorted((a, b) => (b.help?.length ?? 0) - (a.help?.length ?? 0))) {
    const index = unmatched.findIndex(
      (item) =>
        item.file === expected.file &&
        item.code === expected.code &&
        (!expected.help || item.help?.includes(expected.help)),
    );

    assert.notEqual(
      index,
      -1,
      `Expected ${JSON.stringify(expected)}. Received ${JSON.stringify(unmatched)}.`,
    );
    unmatched.splice(index, 1);
  }

  assert.deepEqual(unmatched, [], "Unexpected Oxlint errors.");
}

/** Register a test only when the project explicitly imports this helper. */
export function testLint(options: Options) {
  void test(`Oxlint · ${options.config ?? "project config"}`, () => verifyLint(options));
}
