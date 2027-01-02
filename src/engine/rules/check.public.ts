import { matchesTarget } from "./contract.ts";
import type {
  BoundaryIssue,
  Dependency,
  Evidence,
  ImportContext,
  Issue,
  Phase,
  ProjectGraph,
  Review,
  Selection,
  Source,
} from "../model/contract.ts";
import type {
  FileRule,
  GlobalRule,
  ImportRule,
  RegistryRule,
  Rules,
  Signature,
  SyntaxFacts,
  SyntaxRequest,
} from "./contract.ts";

function getGlobalKeyFilter(globals: readonly GlobalRule[]) {
  const keys = new Set<string>();
  const predicates: ((name: string) => boolean)[] = [];

  for (const { names } of globals) {
    if (typeof names === "function") {
      predicates.push(names);
      continue;
    }

    for (const name of names) {
      keys.add(name.slice(name.lastIndexOf(".") + 1));
    }
  }

  return function matchesKey(key: string) {
    return keys.has(key) || predicates.some((matches) => matches(key));
  };
}

function checksNamedOptions(source: Source, rules: Rules) {
  return rules.namedOptions === true && /\.(?:[cm]?ts|tsx)$/.test(source.file);
}

/** Request only the syntax needed for this file. Import and path policies need no syntax pass. */
export function getSyntaxRequest(source: Source, rules: Rules): SyntaxRequest | undefined {
  const globals = rules.globals?.filter((rule) => !rule.from || rule.from(source)) ?? [];
  const markers = rules.explicitMembers ?? [];
  const comments = rules.noLintDisable === true;
  const maxParameters = rules.maxParameters === false ? undefined : rules.maxParameters;
  const namedOptions = checksNamedOptions(source, rules);
  const noJsx = rules.noJsx?.(source) ?? false;
  const effectCycles = rules.effectCycles?.(source) ?? false;

  if (
    !globals.length &&
    !markers.length &&
    !comments &&
    maxParameters === undefined &&
    !namedOptions &&
    !noJsx &&
    !effectCycles
  ) {
    return undefined;
  }

  return {
    globalKey: globals.length ? getGlobalKeyFilter(globals) : null,
    markers,
    comments,
    maxParameters,
    namedOptions,
    noJsx,
    effectCycles,
  };
}

/** Return the selected bindings for adoption reports or a boolean for whole-edge decisions. */
function matchesImport({
  rule,
  context,
  phase,
}: {
  readonly rule: ImportRule | RegistryRule;
  readonly context: ImportContext;
  readonly phase: Phase | undefined;
}) {
  const { from, dependency } = context;

  if (rule.from && !rule.from(from)) {
    return false;
  }

  if (!matchesTarget(rule.target, context)) {
    return false;
  }

  const { members } = rule;

  if (!members) {
    return !phase || phase === dependency.phase;
  }

  const wholeStatement =
    rule.includeInlineTypes && phase === "runtime" && dependency.phase === "runtime";
  const candidates =
    wholeStatement && dependency.inlineTypes
      ? [...dependency.selections, ...dependency.inlineTypes]
      : dependency.selections;
  const selected = candidates.filter(
    (selection) =>
      (wholeStatement || !phase || phase === selection.phase) &&
      (selection.name === null || members.includes(selection.name)),
  );
  return selected.length ? selected : false;
}

/** A precise import restriction explains one edge. The original boundary remains available as evidence. */
export function checkRestriction({
  context,
  rules,
  boundary,
  evidence,
  previousExternal,
  rejected,
}: {
  readonly evidence?: Evidence | undefined;
  readonly context: ImportContext;
  readonly rules: readonly ImportRule[];
  readonly boundary: BoundaryIssue | null;
  readonly previousExternal: Issue | null;
  /** The rule that supplied the displayed diagnostic, without evaluating selectors again. */
  readonly rejected?: Map<Dependency, ImportRule> | undefined;
}): Issue | null {
  const { dependency } = context;
  const { file, line, column, target, specifier } = dependency;
  function diagnostic(rule: ImportRule) {
    if (rejected && !rejected.has(dependency)) rejected.set(dependency, rule);
    const message = typeof rule.message === "string" ? rule.message : rule.message(context);
    return {
      file,
      line,
      column,
      code: "restricted_import" as const,
      ...(rule.ruleId ? { ruleId: rule.ruleId } : {}),
      message: `${message} Found ${specifier}`,
      ...(target ? { target } : {}),
      ...(boundary ? { boundary } : {}),
    };
  }

  // Strict output explains the edge once. The baseline tracks precedence per binding.
  type Diagnostic = ReturnType<typeof diagnostic>;
  let first: Diagnostic | undefined;
  const bindings = new Map<Selection, Diagnostic>();
  const extra =
    evidence && dependency.inlineTypes && rules.some((rule) => rule.includeInlineTypes)
      ? dependency.inlineTypes.length
      : 0;
  for (const rule of rules) {
    const matched = matchesImport({ rule, context, phase: rule.phase });
    if (!matched) continue;
    if (!evidence || matched === true) {
      if (first) {
        break;
      }
      // A whole-import rule explains a statement once. Keep the second destination for
      // package-aware baselines without rerunning the selector or message.
      if (
        !rule.members &&
        rule.ruleId &&
        dependency.resolution === "external" &&
        previousExternal?.code === "restricted_import" &&
        previousExternal.ruleId === rule.ruleId &&
        previousExternal.line === line &&
        previousExternal.column === column
      ) {
        if (evidence?.packages?.rules.has(rule.ruleId) && dependency.external?.package) {
          evidence.packages.inlineTypes.set(previousExternal, dependency);
        }
        return boundary;
      }
      return diagnostic(rule);
    }
    const selected = matched.filter((selection) => !bindings.has(selection));
    if (!selected.length) {
      continue;
    }
    const issue = diagnostic(rule);
    first ??= issue;
    evidence.imports.set(issue, dependency);
    for (const selection of selected) {
      bindings.set(selection, issue);
    }
    if (bindings.size === dependency.selections.length + extra) {
      break;
    }
  }
  if (first && evidence) {
    evidence.restricted.set(
      dependency,
      Array.from(bindings, ([selection, issue]) => ({ selection, issue })),
    );
  }
  return first ?? boundary;
}

/** A registration is required once per declaring file. Type imports cannot load a runtime declaration. */
export function checkRegistries(
  graph: ProjectGraph & { readonly evidence?: Evidence },
  rules: readonly RegistryRule[],
) {
  const issues: Issue[] = [];

  for (const rule of rules) {
    const registry = graph.modules.get(rule.registry);

    if (!registry && rule.when === "registry-exists") {
      continue;
    }

    const sideEffect = rule.registryImport === "side-effect";
    const loaded = sideEffect
      ? registry?.sideEffectImports
      : new Set(
          registry?.dependencies
            .filter((dependency) => dependency.phase === "runtime")
            .map((dependency) => dependency.target),
        );

    for (const [file, module] of graph.modules) {
      if (
        file === rule.registry ||
        loaded?.has(file) ||
        (!graph.selected.has(file) && !graph.selected.has(rule.registry))
      ) {
        continue;
      }

      const from = graph.sources.get(file);

      if (!from) {
        continue;
      }

      const declaration = module.dependencies.find((dependency) => {
        const to = dependency.target ? (graph.sources.get(dependency.target) ?? null) : null;

        return matchesImport({
          rule,
          context: Object.freeze({ from, dependency, to }),
          phase: "runtime",
        });
      });

      if (declaration) {
        const issue: Issue = {
          file,
          line: declaration.line,
          column: declaration.column,
          code: "missing_registration",
          ...(rule.ruleId ? { ruleId: rule.ruleId } : {}),
          target: rule.registry,
          message:
            rule.message ??
            (sideEffect
              ? `Add a top-level side-effect import of ${file} to ${rule.registry}.`
              : `Add a runtime import of ${file} to ${rule.registry}.`),
        };
        issues.push(issue);
        graph.evidence?.imports.set(issue, declaration);
      }
    }
  }

  return issues;
}

const proxyTraps = new Set([
  "apply",
  "construct",
  "defineProperty",
  "deleteProperty",
  "get",
  "getOwnPropertyDescriptor",
  "getPrototypeOf",
  "has",
  "isExtensible",
  "ownKeys",
  "preventExtensions",
  "set",
  "setPrototypeOf",
]);

function requiresReview(signature: Signature, rules: Rules) {
  const { context, interfaceName, options } = signature;

  if (
    context !== "local" ||
    (interfaceName && rules.reviewInterface?.(interfaceName, signature.kind))
  ) {
    return true;
  }

  if (!options) {
    return false;
  }

  const { constructorName, module, argument, property } = options;

  if ((module === "node:stream" || module === "stream") && argument === 0) {
    return (
      (constructorName === "Writable" && property === "write") ||
      (constructorName === "Transform" && property === "transform")
    );
  }

  return (
    module === null && constructorName === "Proxy" && argument === 1 && proxyTraps.has(property)
  );
}

function isConventionalPath(file: string, strict: boolean) {
  // Routing frameworks use brackets, dollar signs, groups and pathless layout segments.
  const kebab = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
  const route = /^(?:\[\[?(?:\.\.\.)?[\w-]+\]\]?|\([\w-]+\)|[$_][\w$.-]*)(?:\.[a-z0-9]+)*$/;

  return file.split("/").every((part) => kebab.test(part) || (!strict && route.test(part)));
}

/** Check only the selected source. Its imports and registration are checked independently on the graph. */
export function checkSource({
  source,
  rules,
  syntax,
  evidence,
}: {
  readonly source: Source;
  readonly rules: Rules;
  readonly syntax: SyntaxFacts | undefined;
  readonly evidence?: Evidence;
}) {
  const issues: Issue[] = [];
  const reviews: Review[] = [];
  const start = { file: source.file, line: 1, column: 1 };

  const { kebabCase } = rules;
  const checkPath = typeof kebabCase === "function" ? kebabCase(source) : kebabCase;

  if (evidence?.coding) {
    const { coding } = evidence;
    if (checkPath) coding.kebabCasePaths++;
    if (rules.noLintDisable) coding.noLintDisable++;
    if (typeof rules.maxParameters === "number") coding.maxParameters++;
    if (checksNamedOptions(source, rules)) coding.namedOptions++;
    if (syntax?.jsx) coding.noJsx++;
    if (syntax?.effectCycles) coding.effectCycles++;
    if (rules.explicitMembers?.length) coding.explicitMembers++;
  }

  if (checkPath && !isConventionalPath(source.file, kebabCase === "strict")) {
    issues.push({ ...start, code: "source_path", message: "Use kebab-case in the source path." });
  }

  function checkFile(
    code: "restricted_file" | "private_entry",
    checks: readonly FileRule[] | undefined,
  ) {
    const rule = checks?.find((item) => item.from(source));

    if (rule) {
      issues.push({
        ...start,
        code,
        ...(rule.ruleId ? { ruleId: rule.ruleId } : {}),
        message: rule.message,
      });
    }
  }

  checkFile("restricted_file", rules.forbiddenFiles);
  if (source.role === "entry") checkFile("private_entry", rules.privateEntries);

  if (!syntax) {
    return { issues, reviews };
  }

  for (const site of syntax.jsx ?? []) {
    issues.push({
      ...site,
      code: "restricted_jsx",
      message: "Move JSX to the UI and return data from the headless operation.",
    });
  }

  for (const site of syntax.comments) {
    issues.push({
      ...site,
      code: "lint_disable",
      message: "Fix the lint finding instead of disabling it in production source.",
    });
  }

  for (const { name, ...site } of syntax.fields) {
    if (!name || !/^[a-z][A-Za-z0-9]*$/.test(name)) {
      issues.push({
        ...site,
        code: "explicit_members",
        message:
          "Declare each member directly with a lower camel case name. Spreads and computed keys can hide duplicates.",
      });
    }
  }

  for (const { name, ...site } of syntax.globals) {
    const rule = rules.globals?.find(
      (item) =>
        (!item.from || item.from(source)) &&
        (typeof item.names === "function"
          ? !name.includes(".") && item.names(name)
          : item.names.includes(name)),
    );

    if (rule) {
      const message = typeof rule.message === "function" ? rule.message(name) : rule.message;
      issues.push({
        ...site,
        code: "restricted_global",
        ...(rule.ruleId ? { ruleId: rule.ruleId } : {}),
        message:
          message ?? `Inject ${name} through a port instead of reading it from the global object.`,
      });
    }
  }

  for (const signature of syntax.signatures) {
    const { file, line, column, name, count, optionalParameter } = signature;
    const code = optionalParameter === null ? "max_parameters" : "named_options";
    const description =
      optionalParameter === null
        ? `${name} takes ${count} parameter${count === 1 ? "" : "s"}.`
        : `${name} takes an optional positional parameter (${optionalParameter}).`;

    if (requiresReview(signature, rules)) {
      reviews.push({
        file,
        line,
        column,
        code,
        message: `${description} Confirm the caller requires this signature.`,
      });
    } else {
      issues.push({
        file,
        line,
        column,
        code,
        message:
          optionalParameter === null
            ? `${description} Use an object with named properties.`
            : `${description} Move it into an options object with named properties.`,
      });
    }
  }

  return { issues, reviews };
}
