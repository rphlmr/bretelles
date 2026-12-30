import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { contains } from "../engine/ownership/contract.public.ts";
import { pathIn, selectedFiles } from "../definitions/selection.public.ts";
import { focusReport, type NativeReport } from "./report.ts";

export { pathIn } from "../definitions/selection.public.ts";

interface Command {
  program: string;
  args: readonly string[];
}

export interface Context {
  root: string;
  env: Record<string, string | undefined>;
}

export interface Runner {
  label: string;
  command: (context: Context) => Command;
  /** Inventory only. Use when the JSON reporter omits the list of checked files. */
  listFiles?: (context: Context) => Command;
  /** A host that lists checked files in its report can skip ignored candidates itself. */
  skipIgnoredArgs?: readonly string[];
  warningFromStderr?: (stderr: string) => string | undefined;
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
  const list = execute(context, {
    ...command,
    args: [...command.args, ...paths.map((path) => resolve(root, path))],
  });

  if (list.error) throw list.error;

  if (list.status !== 0)
    throw new Error(
      `${label} could not list files for this check. ${list.stderr || list.stdout || list.signal}`,
    );

  return list.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((file) => pathIn(root, file));
}

// ESLint has no --list-files. Routing needs concrete arguments since a directory
// containing only files for another host can make ESLint fail before reporting.
function candidateFiles(root: string, paths: readonly string[]) {
  const files = new Set<string>();

  function visit(path: string) {
    if (path.split("/").some((part) => part === "node_modules" || part === ".git")) return;

    const absolute = join(root, path);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });

    if (stat?.isFile()) files.add(path);
    else if (stat?.isDirectory()) {
      for (const entry of readdirSync(absolute, { withFileTypes: true })) {
        const name = path ? `${path}/${entry.name}` : entry.name;

        if (entry.isDirectory()) visit(name);
        else if (entry.isFile()) files.add(name);
      }
    }
  }

  for (const path of paths) visit(path);

  return [...files];
}

export function runNative(
  adapter: Runner,
  {
    root,
    env,
    scope,
    strict,
    expand,
    incoming,
    checkPaths,
    relatedFiles,
    inventory: listed,
    traversal,
    denyWarnings,
    accepts,
    verify,
    discover,
  }: Context & {
    scope: readonly string[];
    strict: boolean;
    expand: boolean;
    incoming?: string | undefined;
    checkPaths?: ((paths: readonly string[]) => void) | undefined;
    relatedFiles?: ReadonlySet<string> | undefined;
    inventory?: readonly string[] | undefined;
    traversal: readonly { directory: string; reopened: boolean }[];
    denyWarnings: boolean;
    accepts?: ((file: string) => boolean) | undefined;
    verify: boolean;
    discover: boolean;
  },
) {
  const { label } = adapter;
  const token = expand ? randomUUID() : undefined;
  const trace = expand && strict ? incoming : undefined;
  const context = {
    root,
    env: { ...env, BRETELLES_SCOPE_TOKEN: token, BRETELLES_INCOMING_REPORTS: trace },
  };
  const command = adapter.command(context);
  const paths = scope.map((file) => pathIn(root, file));
  // An explicit path can bypass native ignores. Intersect with the host's discovery
  // before requesting individual reporters. Only the original paths count as selected.
  const inventory =
    (relatedFiles || accepts) && adapter.listFiles
      ? (listed ?? listNativeFiles(adapter, context))
      : undefined;
  // Config discovery records parents before children. An explicit path may
  // reopen a nested package under an excluded ancestor for this pass.
  const visible = (path: string) =>
    traversal.findLast(({ directory }) => contains(directory, path))?.reopened ?? true;
  const roots = traversal.filter((entry) => entry.reopened).map((entry) => entry.directory);
  let planned: string[] | undefined;

  if (accepts) {
    const allReporters = expand && !relatedFiles;
    const candidates =
      inventory ?? candidateFiles(root, allReporters ? [""] : [...paths, ...(relatedFiles ?? [])]);
    const selected = selectedFiles({ label, paths, inventory: candidates, requireAll: false });
    planned = candidates.filter(
      (file) =>
        accepts(file) &&
        visible(file) &&
        (selected.has(file) || allReporters || relatedFiles?.has(file)),
    );

    if (!planned.length) return;
  } else if (inventory && relatedFiles) {
    const selected = selectedFiles({ label, paths, inventory });
    const candidates = inventory.filter((file) => selected.has(file) || relatedFiles.has(file));

    if (candidates.length < inventory.length || roots.length) planned = candidates;
  } else if (relatedFiles && adapter.skipIgnoredArgs) {
    // A selector can name a registry that does not exist yet. Only skip missing
    // extra files. The host still has to account for every requested path.
    const candidates = new Set(paths);

    for (const file of relatedFiles) {
      const candidate = pathIn(root, file);

      if (
        visible(candidate) &&
        statSync(join(root, candidate), { throwIfNoEntry: false })?.isFile()
      )
        candidates.add(candidate);
    }

    planned = [...candidates];
  }

  const fallback = roots.length ? [...new Set([".", ...roots, ...(accepts ? [] : paths)])] : [];
  let files = (planned ?? (expand ? fallback : paths)).map((file) => resolve(root, file));
  const flags = planned ? (adapter.skipIgnoredArgs ?? []) : [];
  checkPaths?.(files);
  let result = execute(context, { ...command, args: [...command.args, ...flags, ...files] });

  // No process started when the OS rejected the argument list. Native discovery
  // can still cover a large selection in a single lint pass.
  const code = result.error && "code" in result.error ? result.error.code : undefined;

  if (planned && (code === "E2BIG" || code === "ENAMETOOLONG")) {
    planned = undefined;
    files = fallback.map((file) => resolve(root, file));
    checkPaths?.(files);
    result = execute(context, { ...command, args: [...command.args, ...files] });
  }

  if (result.error) throw result.error;

  const first = result.stdout.trimStart()[0];

  if ((result.status !== 0 && result.status !== 1) || (first !== "[" && first !== "{")) {
    throw new Error(
      `${label} could not complete its check. ${result.stderr || result.stdout || result.signal}`,
    );
  }

  const report = adapter.decode(JSON.parse(result.stdout), root);
  const warning = adapter.warningFromStderr?.(result.stderr);

  if (warning) report.warning = warning;

  const { checked, findings } = report;

  if (!checked) {
    if (result.status === 0 && accepts && adapter.skipIgnoredArgs && !findings.length) return;

    throw new Error(`${label} checked no files.`);
  }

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

  if (!token && !accepts) {
    const inspected =
      strict || discover || (verify && paths.length) ? checkedFiles() : report.files;
    const direct =
      paths.length && verify && inspected
        ? [...selectedFiles({ label, paths, inventory: inspected })]
        : undefined;
    return {
      report,
      failed: result.status === 1,
      files: strict ? (inspected ?? []) : [],
      hidden: [],
      checkedFiles: direct ?? (discover ? inspected : undefined),
      inspected,
    };
  }

  return focusReport({
    label,
    report,
    inventory: checkedFiles(),
    paths,
    strict,
    token,
    trace,
    accepts,
    denyWarnings,
    failed: result.status === 1,
  });
}
