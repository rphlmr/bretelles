import { realpathSync } from "node:fs";
import { clearedComponentEnv, componentLog } from "../plugin/component-log.public.ts";
import { delimiter, join, posix } from "node:path";
import * as z from "zod";

import { isRecord } from "../engine/config/validation.public.ts";
import { checkedReports } from "../definitions/selection.public.ts";
import {
  sharedSources,
  type Guidance,
  type Linter,
  type LinterFinding,
  type LinterReport,
  type SharedProject,
  type PrepareInput,
} from "../linters.ts";
import { projectAdvice } from "../plugin/diagnostics.public.ts";
import { readProject } from "../project.ts";
import { discover, type Host } from "./catalog.ts";
import { inspectGuidance } from "./activation.ts";
import { componentCoverage } from "./component-coverage.ts";
import { guidanceFor, type Catalog } from "./guidance.ts";
import { shareSnapshot } from "../plugin/snapshot.public.ts";
import { runNative, type Context } from "./native.ts";
import { canonical as oxlintId } from "./oxlint-rules.public.ts";
import type { NativeReport } from "./report.ts";
import { checkDirectives } from "./strict.ts";
import { formatList, type Format } from "../formats/contract.public.ts";

export { localCommand, pathIn, type Context } from "./native.ts";
export type { NativeReport } from "./report.ts";

type Entry = Pick<Guidance, "guideline">;

/** Annotate native rule names. Unlisted plugin names stay valid even when completion cannot suggest them. */
export type Rules<Name extends string> = Readonly<
  Partial<Record<Name, Entry>> & Record<string, Entry>
>;

export const pluginOptions = z.strictObject({
  files: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .refine(
          (pattern) =>
            !/^(?:!|\/|[A-Za-z]:)|\\|\0/.test(pattern) && !pattern.split("/").includes(".."),
          "Use positive, root-relative globs in files.",
        ),
    )
    .min(1)
    .exactOptional(),
  denyWarnings: z.boolean().exactOptional(),
  reviewWarnings: z.array(z.string().trim().min(1)).exactOptional(),
});

/** Common execution flags. Native configurations still determine enabled rules and severity. */
export interface PluginFlags<Name extends string = string> {
  /** Root-relative POSIX globs owned by this adapter for targeted checks. Full lint uses the native config. */
  readonly files?: readonly string[];
  /** Ask the linter to fail on warnings. Defaults to false. Configuration hints from Bretelles remain non-blocking. */
  readonly denyWarnings?: boolean;
  /** Treat warnings from these guided rule IDs as reviews. Native errors and failed exits always block. */
  readonly reviewWarnings?: readonly Name[];
}

/** Native warning limits are all-or-nothing. With review exceptions, check the decoded warnings. */
export function warningPolicy(
  {
    denyWarnings = false,
    reviewWarnings = [],
  }: Pick<PluginFlags, "denyWarnings" | "reviewWarnings">,
  nativeLimit: readonly string[],
) {
  return {
    reviewWarnings,
    denyWarnings: denyWarnings && reviewWarnings.length > 0,
    args: denyWarnings && reviewWarnings.length === 0 ? nativeLimit : [],
  };
}

function annotations(label: string, input: Rules<string>): Guidance[] {
  if (!isRecord(input)) throw new TypeError("Pass a map of rule names to guidelines.");

  return Object.entries(input).map(([name, value]) => {
    if (!name.trim() || name.trim() !== name || /[\r\n\0]/.test(name))
      throw new TypeError(`Provide a valid ${label} rule name.`);

    if (!isRecord(value) || "name" in value)
      throw new TypeError(`Provide a guideline under the rule key "${name}".`);

    if (typeof value.guideline !== "string" || !value.guideline.trim())
      throw new TypeError(`Provide a non-empty guideline for "${name}".`);

    for (const key of Object.keys(value)) {
      if (key !== "guideline")
        throw new TypeError(
          `Configure "${key}" in ${label}. Only guideline belongs under "${name}".`,
        );
    }

    return Object.freeze({ name, guideline: value.guideline });
  });
}

interface Adapter extends Host {
  files?: readonly string[] | undefined;
  warnings: ReturnType<typeof warningPolicy>;
  rules: Rules<string>;
  unconfirmed: (
    context: Context & { report: NativeReport; unresolved: ReadonlySet<string> },
  ) => Iterable<string>;
}

function ruleNames({
  adapter,
  entries,
  oxlint,
}: {
  adapter: Adapter;
  entries: readonly Guidance[];
  oxlint: boolean;
}) {
  const canonical = oxlint ? oxlintId : (key: string) => key;
  const explicit = new Map<string, Guidance>();

  for (const entry of entries) {
    const key = canonical(entry.name);

    if (explicit.has(key)) throw new Error(`Duplicate ${adapter.label} guidance for "${key}".`);

    explicit.set(key, entry);
  }

  const review = new Set(adapter.warnings.reviewWarnings.map(canonical));

  function isReview(name: string, severity: LinterFinding["severity"] | undefined) {
    return severity === "warning" && review.has(canonical(name));
  }

  return { canonical, explicit, review, isReview };
}

/** Only the host's own threshold counts warnings routed to review. */
function outcome({
  exitCode,
  warningLimit,
  denyWarnings,
  findings,
  directives,
}: {
  exitCode: number;
  warningLimit: number | undefined;
  denyWarnings: boolean;
} & Pick<LinterReport, "findings" | "directives">): Pick<LinterReport, "failed" | "failure"> {
  if (directives?.length) return { failed: true };

  if (!exitCode && !denyWarnings) return { failed: false };

  let warnings = 0;
  let reviews = 0;
  let error = false;

  for (const finding of findings) {
    if (finding.severity === "error") error = true;

    if (finding.severity === "warning") {
      warnings++;

      if (finding.review) reviews++;
    }
  }

  const denied = denyWarnings && warnings > reviews;
  const failed = exitCode !== 0 || denied;

  if (!failed || error) return { failed };

  const includesReviews = exitCode !== 0 && warningLimit !== undefined && warnings > warningLimit;

  if (includesReviews || denied)
    return {
      failed: true,
      failure: {
        kind: "warning-limit",
        limit: includesReviews ? warningLimit : 0,
        count: includesReviews ? warnings : warnings - reviews,
        includesReviews,
      },
    };

  return { failed: true, failure: { kind: "native-exit", exitCode } };
}

/** Run the native linter once and retain the diagnostics and failures relevant to the requested paths. */
export function createLinter(adapter: Adapter): Linter {
  const { label } = adapter;
  const linter = adapter.engine;
  const patterns = adapter.files?.map((pattern) => pattern.replace(/^\.\//, ""));
  const accepts =
    patterns && ((file: string) => patterns.some((pattern) => posix.matchesGlob(file, pattern)));
  const entries = annotations(label, adapter.rules);
  const format = linter === "bun" ? adapter.flavor : linter;
  const defaults = ruleNames({ adapter, entries, oxlint: format === "oxlint" });

  function summarize(
    {
      report,
      exitCode,
      warningLimit,
      files,
      checkedFiles,
      inspected,
      incoming,
    }: NonNullable<ReturnType<typeof runNative>>,
    {
      root,
      env,
      names: { explicit, canonical, isReview },
      project,
      formats,
      rules,
      plugins,
      discovery,
      components,
    }: Context & {
      names: ReturnType<typeof ruleNames>;
      project: SharedProject["project"] | undefined;
      formats: readonly Format[];
      rules: ReturnType<typeof guidanceFor>;
      plugins: Catalog;
      discovery: boolean;
      components: ReturnType<typeof componentCoverage> | undefined;
    },
  ) {
    const { checked, findings } = report;
    // ESLint permits different plugin objects under one alias in a single
    // config. For checks, resolve only reporters that could receive advice.
    const reporters = discovery
      ? ((inspected && components?.reporters(inspected)) ?? inspected)
      : adapter.engine === "eslint"
        ? [
            ...new Set(
              findings
                .filter(({ rule, reporter }) => rule && reporter !== null && rules.fromPlugin(rule))
                .map(({ at, reporter }) => reporter ?? at.file),
            ),
          ]
        : undefined;
    const resolved =
      discovery || reporters?.length
        ? inspectGuidance(
            {
              root,
              env,
              host: adapter,
              plugins,
              rules,
              canonical,
              isReview,
              files: reporters ?? [],
            },
            findings,
          )
        : undefined;
    const guidance = discovery ? resolved?.guidance : undefined;

    // Installing a shared plugin does not opt into every rule it publishes.
    const unresolved = new Set(explicit.keys());

    for (const finding of findings) {
      if (finding.rule) unresolved.delete(canonical(finding.rule));
    }

    // A diagnostic already proves activation. Only look up the remaining names, once per run.
    let unconfirmed: Iterable<string> = [];

    if (guidance) {
      for (const entry of guidance)
        if (entry.status === "enabled") unresolved.delete(canonical(entry.name));

      unconfirmed = unresolved;
    } else if (unresolved.size) {
      try {
        const paths = report.files && components?.reporters(report.files);
        unconfirmed = adapter.unconfirmed({
          root,
          env,
          report: paths ? { ...report, files: paths } : report,
          unresolved,
        });
      } catch {
        // A failed config lookup cannot change the exit status of a completed lint pass.
        unconfirmed = unresolved;
      }
    }

    const configWarnings = Array.from(
      unconfirmed,
      (key) =>
        `Could not confirm that "${key}" is enabled. Check its name and native configuration.`,
    );

    if (report.warning) configWarnings.push(report.warning);

    const mapped = findings.map(({ rule, at, severity, original, reporter }): LinterFinding => {
      const extra =
        rule === null || (reporter === null && rules.fromPlugin(rule))
          ? undefined
          : (resolved ?? rules).at(rule, reporter ?? at.file);
      return {
        linter,
        rule: extra?.name ?? rule ?? linter,
        at,
        severity,
        ...(extra
          ? projectAdvice(original.message, extra.guideline)
          : { message: original.message }),
        ...(extra && isReview(extra.name, severity) && { review: true }),
        original,
      };
    });
    const { diagnostics, directives } = checkDirectives({
      root,
      files,
      incoming,
      format: report.format,
      respectEslintDisableDirectives: plugins.respectEslintDisableDirectives,
      formats,
      project,
      findings: mapped,
    });

    return {
      checked,
      ...(checkedFiles && { checkedFiles }),
      ...(guidance && { guidance }),
      findings: diagnostics,
      ...(directives.length && { directives }),
      ...(configWarnings.length && { configWarnings }),
      ...outcome({
        exitCode,
        warningLimit,
        denyWarnings: adapter.warnings.denyWarnings,
        findings: diagnostics,
        directives,
      }),
    };
  }

  function prepare(input: PrepareInput): Linter | undefined {
    const root = realpathSync(input.root);
    const formats = formatList.parse(input.formats);
    const policy = input.strict;
    const file = input.mode === "rules" ? input.file : undefined;
    const checking = input.mode === "check" || input.mode === "discover";

    if (file && accepts && !accepts(file)) return;

    const env = {
      ...process.env,
      PATH: [join(root, "node_modules/.bin"), process.env.PATH].filter(Boolean).join(delimiter),
      BRETELLES_PLUGIN_SNAPSHOT: undefined,
      BRETELLES_INCOMING_REPORTS: undefined,
      ...clearedComponentEnv,
    };
    const plugins = discover({ ...input, root, env }, adapter);

    if (file && plugins.inventory && !plugins.inventory.files.includes(file)) return;

    const sources =
      input.mode === "rules" ? undefined : sharedSources(input.sources, plugins.sources);
    // In auto mode the same Bun adapter can load Oxlint or ESLint in different checkouts.
    const names =
      !format && plugins.format === "oxlint"
        ? ruleNames({ adapter, entries, oxlint: true })
        : defaults;
    const { canonical, review, isReview } = names;
    const rules = guidanceFor({ plugins, explicit: names.explicit, canonical, label });

    if (adapter.engine === "bun" && (file || checking)) rules.assertUnambiguous();

    const guidance = file
      ? inspectGuidance({
          root,
          env,
          host: adapter,
          plugins,
          rules,
          canonical,
          isReview,
          files: [file],
        })?.guidance
      : rules.catalog;

    if (!guidance) return;

    if (checking)
      for (const id of review) {
        if (!rules.keys.has(id))
          throw new TypeError(`Provide a guideline for review warning "${id}".`);
      }

    return {
      name: linter,
      supportsStrict: true,
      guidance: Object.freeze(guidance),
      ...(sources && { sources }),
      run({ root: checkout, scope, snapshot, strict = policy ?? false }) {
        if (realpathSync(checkout) !== root)
          throw new Error("Resolve plugins in the checkout being linted.");

        if (policy !== undefined && strict !== policy)
          throw new Error("Prepare the linter again to change strict mode.");

        const index =
          snapshot?.project ??
          (sources && (scope.length || formats.length)
            ? readProject({ ...sources, root, scope, formats, allowTargetScope: true })
            : undefined);
        using shared =
          sources && index
            ? shareSnapshot(
                { root, focused: scope.length > 0, project: index },
                adapter.engine === "bun" ? "json" : "v8",
              )
            : undefined;
        const eslint = (format ?? plugins.format) === "eslint";
        using log = componentLog({
          path: formats.length ? shared?.visits : undefined,
          reporters:
            adapter.engine === "eslint" &&
            plugins.guidance.length > 0 &&
            formats.some(({ name }) => name === "astro"),
          eslint,
          strict,
        });
        const nativeEnv = {
          ...env,
          ...shared?.env,
          ...(!sources && { BRETELLES_PLUGIN_SNAPSHOT: "disabled" }),
        };
        const project = shared?.project;
        const expand = !!(
          scope.length &&
          (project?.selected.size || project?.selectedConsumers?.size)
        );
        const components = log
          ? componentCoverage({
              root,
              env: nativeEnv,
              host: adapter,
              plugins,
              rules,
              canonical,
              isReview,
              project: index,
              log,
              formats,
            })
          : undefined;
        const result = runNative(adapter, {
          root,
          env: { ...nativeEnv, ...log?.env },
          scope,
          strict,
          discover: input.mode === "discover",
          accepts: scope.length ? accepts : undefined,
          expand,
          verifyComponents: components?.verify,
          incoming: eslint && !formats.length ? undefined : shared?.incoming,
          relatedFiles: expand ? plugins.relatedFiles(nativeEnv) : undefined,
          inventory: plugins.inventory,
          checkPaths: plugins.checkPaths,
          traversal: plugins.traversal,
          warningLimit: adapter.warnings.args.length ? 0 : plugins.warningLimit,
        });

        if (!result)
          return { checked: 0, checkedFiles: [], failed: false, findings: [], guidance: [] };

        return summarize(result, {
          root,
          env: nativeEnv,
          names,
          rules,
          project: index,
          formats,
          plugins,
          discovery: input.mode === "discover",
          components,
        });
      },
    };
  }

  return {
    name: linter,
    supportsStrict: true,
    guidance: Object.freeze(entries),
    prepare,
    run(input) {
      const prepared = prepare({
        root: input.root,
        mode: "check",
        scope: input.scope,
        strict: input.strict ?? false,
      });

      if (!prepared) throw new Error(`${label} did not prepare a check.`);

      const raw = prepared.run(input);
      const [report = raw] = checkedReports({
        root: input.root,
        scope: input.scope,
        reports: [raw],
        label,
      });

      return report;
    },
  };
}
