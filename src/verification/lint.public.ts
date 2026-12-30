import assert from "node:assert/strict";
import { realpathSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import * as z from "zod";

import { SourceFileSchema } from "../definitions/contract.public.ts";
import { createFixture } from "../definitions/testing.public.ts";
import { dependencyFolders } from "../definitions/node.public.ts";
import { isRecord, parseDefinition } from "../engine/config/validation.public.ts";
import { oxlintConfig, readJsonConfig } from "../definitions/oxlint-config.public.ts";
import { FixturePathSchema, RootSchema, localFile, runNode } from "./fixtures.ts";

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
      code: z.string().nullish(),
      message: z.string().optional(),
      help: z.string().nullish(),
    }),
  ),
});

interface Options {
  /** Trusted checkout with Oxlint installed. Defaults to the current working directory. */
  readonly root?: string;
  /** Native configuration path. Omit to use Oxlint's project config. */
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

// Keep native file globs relative to the fixture. The trusted configuration
// and its dependencies still belong to the checkout that supplied them.
function fixtureConfig(
  config: unknown,
  origin: { base: string; printed: boolean },
): Record<string, unknown> {
  if (!isRecord(config)) throw new TypeError("Expected an Oxlint configuration.");

  const { base, printed } = origin;
  const resolved = { ...config };
  function local(specifier: unknown) {
    return typeof specifier === "string" && specifier.startsWith(".")
      ? resolve(base, specifier)
      : specifier;
  }

  if (Array.isArray(config.jsPlugins))
    resolved.jsPlugins = config.jsPlugins.map((entry) =>
      isRecord(entry) ? { ...entry, specifier: local(entry.specifier) } : local(entry),
    );

  if (Array.isArray(config.extends))
    resolved.extends = config.extends.map((entry) =>
      typeof entry === "string" ? resolve(base, entry) : fixtureConfig(entry, origin),
    );

  if (Array.isArray(config.overrides))
    resolved.overrides = config.overrides.map((entry) => {
      const override = fixtureConfig(entry, origin);

      // Oxlint expands *.ts to **/*.ts, while ./*.ts prints as *.ts. Restore
      // only the latter anchor before giving the printed config back to Oxlint.
      if (printed && Array.isArray(override.files))
        override.files = override.files.map((pattern) =>
          typeof pattern === "string" && !pattern.includes("/") ? `./${pattern}` : pattern,
        );

      return override;
    });

  return resolved;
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
  const selected = config ?? oxlintConfig(root);

  if (!selected) throw new Error(`No Oxlint configuration found in ${root}.`);

  const path = localFile(root, selected);
  const searchPath = [join(root, "node_modules/.bin"), process.env.PATH]
    .filter(Boolean)
    .join(delimiter);
  // Avoid flattening JSON extends. The native loader resolves their plugins
  // relative to the config that declared them.
  const printed = !/\.jsonc?$/.test(path);
  const original: unknown = !printed
    ? readJsonConfig(path)
    : JSON.parse(
        runNode({
          root,
          searchPath,
          args: [lint, "--config", path, "--print-config", "--disable-nested-config"],
        }),
      );
  const folders = [...dependencyFolders(root)];
  const projectPath = `${"workspace/".repeat(Math.max(0, folders.length - 1))}project`;
  const settings = fixtureConfig(original, { base: dirname(path), printed });
  using fixture = createFixture({
    from: "git",
    files: {
      [`${projectPath}/.oxlintrc.json`]: JSON.stringify(settings),
      ...Object.fromEntries(
        Object.entries(files).map(([name, text]) => [`${projectPath}/${name}`, text]),
      ),
    },
  });
  const directory = join(fixture.root, projectPath);
  // Preserve local-before-hoisted resolution. Keep links outside the project
  // being linted and create them only after the fixture's files are in place.
  let parent = directory;

  for (const folder of folders) {
    parent = dirname(parent);
    symlinkSync(folder, join(parent, "node_modules"), "junction");
  }

  const stdout = runNode({
    root: directory,
    args: [
      lint,
      "--config",
      join(directory, ".oxlintrc.json"),
      "--format",
      "json",
      "--quiet",
      "--disable-nested-config",
      directory,
    ],
    exit: errors.length ? 1 : 0,
    searchPath,
  });

  if (!stdout.trimStart().startsWith("{")) {
    throw new Error(`Oxlint did not return a JSON report. ${stdout.trim()}`);
  }

  const report = parseDefinition(ReportSchema, JSON.parse(stdout));
  assert.equal(report.number_of_files, Object.keys(files).length, "Oxlint skipped a fixture file.");
  const unmatched = report.diagnostics.map(({ filename, code, help, message }) => {
    if (!code)
      throw new Error(`${filename}: ${message ?? "Missing Oxlint diagnostic identifier."}`);

    return {
      file: relative(directory, resolve(directory, filename)).split(sep).join("/"),
      code,
      help,
    };
  });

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
