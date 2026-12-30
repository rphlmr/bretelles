import { capture } from "../definitions/output.public.ts";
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
  /** Native options that keep file comments from overriding project settings. */
  strictArgs?: readonly string[];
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

function listNativeFiles(adapter: Runner, context: Context & { paths?: readonly string[] }) {
  const { root, paths = [] } = context;
  const { label } = adapter;

  if (!adapter.listFiles)
    throw new Error(`${label} reported an incomplete file list for this check.`);

  const command = adapter.listFiles(context);
  using list = capture({
    root,
    env: context.env,
    ...command,
    args: [...command.args, ...paths.map((path) => resolve(root, path))],
  });

  if (list.error) throw list.error;

  if (list.status !== 0)
    throw new Error(
      `${label} could not list files for this check. ${list.stderr || list.text(label) || list.signal}`,
    );

  return Array.from(list.records("\n"), (file) => pathIn(root, file));
}

export interface NativeInventory {
  readonly files: readonly string[];
  /** Files accepted only when passed explicitly, absent from automatic discovery. */
  readonly reopened: readonly string[];
}

export function nativeInventory(
  adapter: Runner,
  context: Context & { paths?: readonly string[]; explicit?: readonly string[] },
): NativeInventory {
  const files = listNativeFiles(adapter, context);
  const missing = new Set(context.explicit);

  if (!missing.size) return { files, reopened: [] };

  for (const file of files) missing.delete(file);

  // An explicit file can bypass a Git ignore. Never reopen its siblings or
  // infer that the host will also bypass a native ignore pattern.
  const paths = [...missing].filter((file) =>
    lstatSync(join(context.root, file), { throwIfNoEntry: false })?.isFile(),
  );

  if (!paths.length) return { files, reopened: [] };

  const accepted = listNativeFiles(adapter, { ...context, paths });
  const reopened = [...new Set(accepted.filter((file) => missing.has(file)))];

  return { files: [...files, ...reopened], reopened };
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
    verifyComponents,
    checkPaths,
    relatedFiles,
    inventory: listed,
    traversal,
    warningLimit,
    accepts,
    discover,
  }: Context & {
    scope: readonly string[];
    strict: boolean;
    expand: boolean;
    incoming?: string | undefined;
    verifyComponents?:
      | ((files: readonly string[], findings: NativeReport["findings"]) => void)
      | undefined;
    checkPaths?: ((paths: readonly string[]) => void) | undefined;
    relatedFiles?: ReadonlySet<string> | undefined;
    inventory?: NativeInventory | undefined;
    traversal: readonly { directory: string; reopened: boolean }[];
    warningLimit: number | undefined;
    accepts?: ((file: string) => boolean) | undefined;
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
  const lintArgs =
    strict && adapter.strictArgs ? [...command.args, ...adapter.strictArgs] : command.args;
  const paths = scope.map((file) => pathIn(root, file));
  // An explicit path can bypass native ignores. Intersect with the host's discovery
  // before requesting individual reporters. Only the original paths count as selected.
  const discovery =
    (expand || accepts) && adapter.listFiles
      ? (listed ?? nativeInventory(adapter, { ...context, explicit: paths }))
      : undefined;
  const inventory = discovery?.files;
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

  // Oxlint visits a visible file twice if given both "." and the file.
  const reopened = discovery?.reopened ?? [];
  const fallback = roots.length
    ? [...new Set([".", ...roots, ...(accepts ? [] : paths), ...reopened])]
    : reopened.length
      ? [".", ...reopened]
      : [];
  let files = (planned ?? (expand ? fallback : paths)).map((file) => resolve(root, file));
  const flags = planned ? (adapter.skipIgnoredArgs ?? []) : [];
  checkPaths?.(files);
  using resources = new DisposableStack();
  const execute = (args: readonly string[]) =>
    resources.use(capture({ ...context, ...command, args }));
  let result = execute([...lintArgs, ...flags, ...files]);

  // No process started when the OS rejected the argument list. Native discovery
  // can still cover a large selection in a single lint pass.
  const code = result.error && "code" in result.error ? result.error.code : undefined;

  if (planned && (code === "E2BIG" || code === "ENAMETOOLONG")) {
    planned = undefined;
    files = fallback.map((file) => resolve(root, file));
    checkPaths?.(files);
    result = execute([...lintArgs, ...files]);
  }

  if (result.error) throw result.error;

  const stdout = result.text(label);
  const first = stdout.trimStart()[0];

  if ((result.status !== 0 && result.status !== 1) || (first !== "[" && first !== "{")) {
    throw new Error(
      `${label} could not complete its check. ${result.stderr || stdout || result.signal}`,
    );
  }

  const report = adapter.decode(JSON.parse(stdout), root);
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
      (!files.length ? listed?.files : undefined) ??
      listNativeFiles(adapter, { ...context, paths: files });

    if (checkedPaths.length !== checked)
      throw new Error(`${label} reported an incomplete file list for this check.`);

    return checkedPaths;
  }

  const inventoryForReport =
    token || accepts || strict || discover || paths.length || verifyComponents
      ? checkedFiles()
      : report.files;

  if (verifyComponents && inventoryForReport)
    verifyComponents(accepts ? inventoryForReport.filter(accepts) : inventoryForReport, findings);

  if (!token && !accepts) {
    const inspected = inventoryForReport;
    const direct =
      paths.length && inspected
        ? [...selectedFiles({ label, paths, inventory: inspected })]
        : undefined;
    return {
      report,
      exitCode: result.status,
      warningLimit,
      files: strict ? (inspected ?? []) : [],
      incoming: [],
      checkedFiles: direct ?? (discover ? inspected : undefined),
      inspected,
    };
  }

  return focusReport({
    label,
    report,
    inventory: inventoryForReport ?? checkedFiles(),
    paths,
    strict,
    token,
    trace,
    accepts,
    warningLimit,
    exitCode: result.status,
  });
}
