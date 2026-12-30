import { realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import * as z from "zod";

import { isRecord } from "../engine/config/validation.public.ts";
import { sharedSources, type Guidance, type Linter, type LinterFinding } from "../linters.ts";
import { projectAdvice } from "../plugin/diagnostics.public.ts";
import { readProject } from "../project.ts";
import { discover, type Host } from "./catalog.ts";
import { shareSnapshot, type SharedProject } from "../plugin/snapshot.public.ts";
import { runNative, type Context } from "./native.ts";
import type { NativeFinding, NativeReport } from "./report.ts";
import { checkSuppressions } from "./suppressions.ts";

export { localCommand, pathIn, type Context } from "./native.ts";
export type { NativeReport } from "./report.ts";

type Entry = Pick<Guidance, "guideline">;

/** Annotate native rule names. Unlisted plugin names stay valid even when completion cannot suggest them. */
export type Rules<Name extends string> = Readonly<
  Partial<Record<Name, Entry>> & Record<string, Entry>
>;

export const pluginOptions = z.strictObject({
  denyWarnings: z.boolean().exactOptional(),
  reviewWarnings: z.array(z.string().trim().min(1)).exactOptional(),
});

/** Common execution flags. Native configurations still determine enabled rules and severity. */
export interface PluginFlags<Name extends string = string> {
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
  warnings: ReturnType<typeof warningPolicy>;
  rules: Rules<string>;
  unconfirmed: (
    context: Context & { report: NativeReport; unresolved: ReadonlySet<string> },
  ) => Iterable<string>;
  canonical?: (name: string) => string;
}

/** Run the native linter once and retain the diagnostics and failures relevant to the requested paths. */
export function createLinter(adapter: Adapter): Linter {
  const { label, canonical = (key) => key } = adapter;
  const linter = adapter.engine;
  const explicit = new Map<string, Guidance>();

  for (const checked of annotations(label, adapter.rules)) {
    const key = canonical(checked.name);

    if (explicit.has(key)) throw new Error(`Duplicate ${label} guidance for "${key}".`);

    explicit.set(key, checked);
  }

  const review = new Set(adapter.warnings.reviewWarnings.map(canonical));

  function isReview({ rule, severity }: Pick<NativeFinding, "rule" | "severity">) {
    return severity === "warning" && rule !== null && review.has(canonical(rule));
  }

  function summarize(
    { report, failed, files }: ReturnType<typeof runNative>,
    {
      root,
      env,
      project,
      rules,
    }: Context & {
      project: SharedProject["project"] | undefined;
      rules: ReadonlyMap<string, Guidance>;
    },
  ) {
    const { checked, findings } = report;

    const unresolved = new Set(rules.keys());

    for (const finding of findings) {
      if (finding.rule) unresolved.delete(canonical(finding.rule));
    }

    // A diagnostic already proves activation. Only look up the remaining names, once per run.
    let unconfirmed: Iterable<string> = [];

    if (unresolved.size) {
      try {
        unconfirmed = adapter.unconfirmed({ root, env, report, unresolved });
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

    const mapped = findings.map(({ rule, at, severity, original }): LinterFinding => {
      const extra = rule === null ? undefined : rules.get(canonical(rule));
      return {
        linter,
        rule: extra?.name ?? rule ?? linter,
        at,
        severity,
        ...(extra
          ? projectAdvice(original.message, extra.guideline)
          : { message: original.message }),
        ...(isReview({ rule, severity }) && { review: true }),
        original,
      };
    });
    const { diagnostics, suppressions } = checkSuppressions({
      root,
      files,
      format: report.format,
      project,
      findings: mapped,
    });

    return {
      checked,
      findings: diagnostics,
      ...(suppressions.length && { suppressions }),
      ...(configWarnings.length && { configWarnings }),
      // With an explicit review list, a blanket native warning limit would also
      // reject reviews. Enforce the remaining warnings here, never swallowing a failed exit.
      failed:
        failed ||
        suppressions.length > 0 ||
        (adapter.warnings.denyWarnings &&
          findings.some((finding) => finding.severity === "warning" && !isReview(finding))),
    };
  }

  function prepare(input: string, mode: "rules" | "check"): Linter {
    const root = realpathSync(input);
    const env = {
      ...process.env,
      PATH: [join(root, "node_modules/.bin"), process.env.PATH].filter(Boolean).join(delimiter),
      BRETELLES_PLUGIN_SNAPSHOT: undefined,
    };
    const plugins = discover({ root, env, mode }, adapter);
    const sources = sharedSources(plugins.sources);
    const rules = new Map(explicit);

    for (const entry of plugins.guidance) {
      const key = canonical(entry.name);

      if (explicit.has(key)) continue;

      const previous = rules.get(key);

      if (previous && previous.guideline !== entry.guideline)
        throw new Error(`Conflicting ${label} plugin guidelines for "${key}".`);

      rules.set(key, entry);
    }

    for (const id of review) {
      if (!rules.has(id)) throw new TypeError(`Provide a guideline for review warning "${id}".`);
    }

    return {
      name: linter,
      supportsStrict: true,
      guidance: Object.freeze([...rules.values()]),
      ...(sources && { sources }),
      run({ root: checkout, scope, snapshot, strict = false }) {
        if (realpathSync(checkout) !== root)
          throw new Error("Resolve plugins in the checkout being linted.");

        const index =
          snapshot?.project ??
          (sources && scope.length
            ? readProject({ ...sources, root, scope, allowTargetScope: true })
            : undefined);
        using shared =
          sources && index
            ? shareSnapshot(
                { root, focused: scope.length > 0, project: index },
                adapter.engine === "bun" ? "json" : "v8",
              )
            : undefined;
        const nativeEnv = { ...env, ...shared?.env };
        const project = shared?.project;
        const expand = !!(
          scope.length &&
          (project?.selected.size || project?.selectedConsumers?.size)
        );
        const result = runNative(adapter, {
          root,
          env: nativeEnv,
          scope,
          strict,
          expand,
          relatedFiles: expand ? plugins.relatedFiles(nativeEnv) : undefined,
          inventory: plugins.inventory,
          denyWarnings: adapter.warnings.args.length > 0,
        });

        return summarize(result, { root, env: nativeEnv, rules, project: index });
      },
    };
  }

  return {
    name: linter,
    supportsStrict: true,
    guidance: Object.freeze([...explicit.values()]),
    prepare,
    run(input) {
      return prepare(input.root, "check").run(input);
    },
  };
}
