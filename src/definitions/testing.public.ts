/// <reference lib="esnext.disposable" preserve="true" />
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as z from "zod";

import { readProject } from "../project.ts";
import type { SourceOptions } from "../engine/scan.public.ts";
import { sharedSources, type Linter, type LinterReport } from "../linters.ts";
import { formatList, type Format } from "../formats/contract.public.ts";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { PackageNameSchema, ProjectPathSchema } from "./contract.public.ts";
import { installedPackage } from "./node.public.ts";
import { checkedReports } from "./selection.public.ts";

function initGit(directory: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  execFileSync("git", ["init", "--quiet"], { cwd: directory, env });
}

type Files = Readonly<Record<string, string>>;
function writeFixture(root: string, files: Files) {
  for (const [file, text] of Object.entries(files)) {
    const path = parseDefinition(ProjectPathSchema, file);

    if (path.toLowerCase().split("/").includes(".git")) {
      throw new Error(`Use a project file outside Git metadata for "${file}".`);
    }

    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, text, { flag: "wx" });
  }
}

const FixtureSchema = z.strictObject({
  files: z.record(z.string(), z.string()),
  from: z.literal("git").exactOptional(),
  dependencies: z.array(PackageNameSchema).readonly().default([]),
  root: z.string().min(1).default("."),
});

interface Fixture {
  /** Map root-relative paths to file contents. Files are created in a disposable checkout. */
  readonly files: Files;
  /** Initialize a local repository for tests using `sources.from: "git"`. Files start untracked. */
  readonly from?: "git";
  /** Link these installed packages into the fixture's node_modules. Defaults to none. */
  readonly dependencies?: readonly string[];
  /** Project supplying the dependencies. Defaults to the current working directory. */
  readonly root?: string;
}

/**
 * Create a disposable checkout. Use `using` to clean it up at the end of the test.
 * @example using app = createFixture({ files: { "src/index.ts": "export {};" } })
 */
export function createFixture(input: Fixture) {
  const { files, from, root, dependencies } = parseDefinition(FixtureSchema, input);
  const fixture = mkdtempDisposableSync(join(tmpdir(), "bretelles-lint-"));

  try {
    const directory = realpathSync(fixture.path);

    if (from === "git") initGit(directory);

    writeFixture(directory, files);

    for (const name of dependencies) {
      const target = join(directory, "node_modules", name);
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(installedPackage(root, name), target, "junction");
    }

    return { root: directory, [Symbol.dispose]: () => fixture.remove() };
  } catch (cause) {
    fixture.remove();
    throw cause;
  }
}

/** Input files include the native linter config. Only explicitly linked dependencies are available. */
export interface LintFixture extends Fixture {
  /** Additional component formats used by this fixture. */
  readonly formats?: readonly Format[];
  /** Match defineBretelles's inline configuration policy. Defaults to true. */
  readonly strict?: boolean;
  /** Optional paths to check. Defaults to the entire fixture. */
  readonly scope?: readonly string[];
  /** Source selection for a shared project index. A native-only linter needs no index. */
  readonly sources?: SourceOptions;
}

/** The native findings relevant to the requested scope, plus selected paths when sharing an index. */
export interface LintResult extends LinterReport {
  readonly selected?: ReadonlySet<string>;
}

/**
 * Run one configured adapter in a disposable checkout. A lint error is a testable result.
 * An incomplete run throws. Use the assertions of your test runner to check report.findings.
 * @example runLint(lint, { files, dependencies: ["oxlint"] })
 */
export function runLint(
  linter: Linter,
  { scope = [], sources, formats: configured = [], strict = true, ...fixture }: LintFixture,
): LintResult {
  const formats = formatList.parse(configured);
  using app = createFixture({
    ...fixture,
    files: { ".gitignore": "node_modules/\n", ...fixture.files },
    ...(sources?.from === "git" && { from: "git" }),
  });
  const root = app.root;

  const prepared = linter.prepare
    ? linter.prepare({ root, mode: "check", scope, strict, formats, ...(sources && { sources }) })
    : linter;

  if (!prepared) throw new Error(`${linter.name} did not prepare a check.`);

  const options = sharedSources(sources, [prepared]);

  if (options?.from === "git" && !fixture.from && sources?.from !== "git") initGit(root);

  const project =
    options && readProject({ ...options, root, scope, formats, allowTargetScope: true });
  const raw = prepared.run({ root, scope, strict, ...(project && { snapshot: { project } }) });
  const [report = raw] = checkedReports({ root, scope, reports: [raw], label: prepared.name });

  return project ? { ...report, selected: project.selected } : report;
}
