import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { focusReport, selectedFiles, type NativeReport } from "./report.ts";

export function pathIn(root: string, file: string) {
  const path = relative(root, resolve(root, file));

  if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`))
    throw new Error(`Lint path outside the project: ${file}`);

  return path.split(sep).join("/");
}

interface Command {
  program: string;
  args: readonly string[];
}

export interface Context {
  root: string;
  env: NodeJS.ProcessEnv;
}

export interface Runner {
  label: string;
  command: (context: Context) => Command;
  /** Inventory only. Use when the JSON reporter omits the list of checked files. */
  listFiles?: (context: Context) => Command;
  /** A host that lists checked files in its report can skip ignored candidates itself. */
  skipIgnoredArgs?: readonly string[];
  decode: (input: unknown, root: string) => NativeReport;
}

export function localCommand(input: {
  label: string;
  package: string;
  entry: string;
  args: string[];
}): Runner["command"] {
  return ({ root }) => {
    try {
      const manifest = createRequire(join(root, "package.json")).resolve(
        `${input.package}/package.json`,
      );
      return {
        program: process.execPath,
        args: [join(dirname(manifest), input.entry), ...input.args],
      };
    } catch (cause) {
      throw new Error(
        `Install ${input.label} in the project or remove the ${input.label} linter from your Bretelles configuration.`,
        { cause },
      );
    }
  };
}

function execute(context: Context, { program, args }: Command) {
  return spawnSync(program, args, {
    cwd: context.root,
    env: context.env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function listNativeFiles(adapter: Runner, context: Context & { paths?: readonly string[] }) {
  const { root, paths = [] } = context;
  const { label } = adapter;

  if (!adapter.listFiles)
    throw new Error(`${label} reported an incomplete file list for this check.`);

  const command = adapter.listFiles(context);
  const list = execute(context, { ...command, args: [...command.args, ...paths] });

  if (list.error) throw list.error;

  if (list.status !== 0)
    throw new Error(`${label} could not list files for this check. ${list.stderr}`);

  return list.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((file) => pathIn(root, file));
}

export function runNative(
  adapter: Runner,
  {
    root,
    env,
    scope,
    strict,
    expand,
    relatedFiles,
    inventory: listed,
    denyWarnings,
  }: Context & {
    scope: readonly string[];
    strict: boolean;
    expand: boolean;
    relatedFiles?: ReadonlySet<string> | undefined;
    inventory?: readonly string[] | undefined;
    denyWarnings: boolean;
  },
) {
  const { label } = adapter;
  const token = expand ? randomUUID() : undefined;
  const context = { root, env: { ...env, BRETELLES_SCOPE_TOKEN: token } };
  const command = adapter.command(context);
  const paths = scope.map((file) => pathIn(root, file));
  // An explicit path can bypass native ignores. Intersect with the host's discovery
  // before requesting individual reporters. Only the original paths count as selected.
  const inventory =
    relatedFiles && adapter.listFiles ? (listed ?? listNativeFiles(adapter, context)) : undefined;
  let planned: string[] | undefined;

  if (inventory && relatedFiles) {
    const selected = selectedFiles({ label, paths, inventory });
    const candidates = inventory.filter((file) => selected.has(file) || relatedFiles.has(file));

    if (candidates.length < inventory.length) planned = candidates;
  } else if (relatedFiles && adapter.skipIgnoredArgs) {
    // A selector can name a registry that does not exist yet. Only skip missing
    // extra files. The host still has to account for every requested path.
    const candidates = new Set(paths);

    for (const file of relatedFiles) {
      const candidate = pathIn(root, file);

      if (statSync(join(root, candidate), { throwIfNoEntry: false })?.isFile())
        candidates.add(candidate);
    }

    planned = [...candidates];
  }

  const files = (planned ?? (expand ? [] : paths)).map((file) => resolve(root, file));
  const flags = planned ? (adapter.skipIgnoredArgs ?? []) : [];
  let result = execute(context, { ...command, args: [...command.args, ...flags, ...files] });

  // No process started when the OS rejected the argument list. Native discovery
  // can still cover a large selection in a single lint pass.
  const code = result.error && "code" in result.error ? result.error.code : undefined;

  if (planned && (code === "E2BIG" || code === "ENAMETOOLONG")) {
    planned = undefined;
    result = execute(context, command);
  }

  if (result.error) throw result.error;

  const first = result.stdout.trimStart()[0];

  if ((result.status !== 0 && result.status !== 1) || (first !== "[" && first !== "{")) {
    throw new Error(
      `${label} could not complete its check. ${result.stderr || result.stdout || result.signal}`,
    );
  }

  const report = adapter.decode(JSON.parse(result.stdout), root);
  const { checked, findings } = report;

  if (!checked) throw new Error(`${label} checked no files.`);

  if (result.status === 1 && !findings.length)
    throw new Error(`${label} failed without diagnostics. ${result.stderr}`);

  function checkedFiles() {
    if (report.files) return report.files;

    const checkedPaths =
      planned ??
      inventory ??
      (!files.length ? listed : undefined) ??
      listNativeFiles(adapter, { ...context, paths: files });

    if (checkedPaths.length !== checked)
      throw new Error(`${label} reported an incomplete file list for this check.`);

    return checkedPaths;
  }

  if (!token) return { report, failed: result.status === 1, files: strict ? checkedFiles() : [] };

  return focusReport({
    label,
    report,
    inventory: checkedFiles(),
    paths,
    strict,
    token,
    denyWarnings,
    failed: result.status === 1,
  });
}
