import { noGlobalsCheck, type GlobalRestriction } from "../checks/globals.public.ts";
import { noForwardingCheck, type ForwardingRestriction } from "../checks/forwarding.public.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import { booleanResult } from "../engine/config/validation.public.ts";
import type { ModuleFacts, Signature } from "../engine/model/contract.public.ts";
import type { PluginFile, RuleFactory } from "./contract.ts";
import { diagnosticMessage, reportAt } from "./diagnostics.public.ts";
import { readModule } from "./modules.public.ts";
import { indexed, withRelatedFiles } from "./scope.public.ts";
import { componentVisit } from "./component.ts";

/** Check each selected source path once. Return a message to report at the start of the file. */
export function onFile(
  check: (file: string, input: PluginFile) => string | undefined,
): RuleFactory {
  assertVisitor(check);
  const create: RuleFactory = (context, input) => ({
    Program() {
      const { project, file } = input;

      if (!project.selected.has(file)) return;

      const visit = componentVisit(input);

      if (visit && !visit.fileStart) return;

      const message = check(file, input);

      if (message !== undefined) {
        reportAt(
          { context, input },
          {
            at: { file, line: 1, column: 1 },
            message: diagnosticMessage(message),
          },
        );
      }
    },
  });

  return withRelatedFiles(indexed(create), []);
}

type Facts = Pick<ModuleFacts, "aliases" | "globals" | "signatures" | "directExports">;

/**
 * Inspect a selected module's indexed facts. Native syntax visitors are preferable when
 * a check only needs the current AST. A custom index must supply the requested data.
 * @example onEach("globals", ({ path }) => path[0] === "window" ? "Inject the host." : undefined)
 */
export function onEach<Key extends keyof Facts>(
  key: Key,
  check: (fact: Facts[Key][number], input: PluginFile) => string | undefined,
): RuleFactory {
  assertVisitor(check);
  const create: RuleFactory = (context, input) => ({
    Program() {
      const { project, file } = input;

      if (!project.selected.has(file)) return;

      const module = readModule(project, file);

      if (!module) return;

      const facts = module[key];

      if (!facts) throw new TypeError(`Provide ${key} in the module index for "${file}".`);

      for (const at of facts) {
        const visit = componentVisit(input);

        if (visit && !visit.local(at)) continue;

        const message = check(at, input);

        if (message !== undefined)
          reportAt({ context, input }, { at, message: diagnosticMessage(message) });
      }
    },
  });

  return withRelatedFiles(indexed(create), []);
}

/** A shared parameter limit with a project-specific test for caller-owned signatures. */
export interface ParameterLimit {
  /** Maximum number of declared parameters, excluding the TypeScript this parameter. */
  readonly max: number;
  /** Return true when the caller may require this positional signature. */
  readonly isExternal: (signature: Signature) => boolean;
}

/** Two independently configurable checks for the same parameter limit. */
export interface ParameterRules {
  readonly internal: RuleFactory;
  readonly external: RuleFactory;
}

/**
 * Split over-limit signatures into two independently configurable rules. Both use
 * the same classification for each indexed signature. The linter sets each severity.
 * @example const parameters = maxParameters({ max: 2, isExternal: s => s.callback || s.decorated })
 */
export function maxParameters({ max, isExternal }: ParameterLimit): ParameterRules {
  if (!Number.isSafeInteger(max) || max < 0)
    throw new TypeError("Provide a nonnegative integer for max.");

  assertVisitor(isExternal);
  const classification = new WeakMap<Signature, keyof ParameterRules>();

  function group(kind: keyof ParameterRules) {
    return onEach("signatures", (signature) => {
      if (signature.count <= max) return;

      let actual = classification.get(signature);

      if (!actual) {
        actual = booleanResult(isExternal(signature), "isExternal") ? "external" : "internal";
        classification.set(signature, actual);
      }

      if (actual !== kind) return;

      return `${signature.name} takes ${signature.count} parameters.`;
    });
  }

  return { internal: group("internal"), external: group("external") };
}

/** Detect reads of host globals with local bindings and erased references excluded. */
export function noGlobals(options: GlobalRestriction) {
  const check = noGlobalsCheck(options);
  return onEach("globals", (item, { project }) => check(item, project));
}

/** Detect forwarded bindings, local aliases and export lists in the chosen entries. */
export function noForwarding(options: ForwardingRestriction) {
  const check = noForwardingCheck(options);
  return onEach("aliases", (item, { project }) => check(item, project));
}
