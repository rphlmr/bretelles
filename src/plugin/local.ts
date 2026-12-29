import { noGlobalsCheck, type GlobalRestriction } from "../checks/globals.public.ts";
import { noForwardingCheck, type ForwardingRestriction } from "../checks/forwarding.public.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import type { ModuleFacts } from "../engine/model/contract.public.ts";
import type { PluginFile, PluginRule } from "./contract.ts";
import { diagnosticMessage, reportAt } from "./diagnostics.public.ts";
import { readModule } from "./modules.public.ts";
import { withRelatedFiles } from "./scope.public.ts";

/** Check each selected source path once. Return a message to report at the start of the file. */
export function onFile(
  check: (file: string, input: PluginFile) => string | undefined,
): PluginRule["create"] {
  assertVisitor(check);
  const create: PluginRule["create"] = (context, input) => ({
    Program() {
      const { project, file } = input;

      if (!project.selected.has(file)) return;

      const message = check(file, input);

      if (message !== undefined)
        reportAt(context, {
          at: { file, line: 1, column: 1 },
          message: diagnosticMessage(message),
        });
    },
  });

  return withRelatedFiles(create, []);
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
): PluginRule["create"] {
  assertVisitor(check);
  const create: PluginRule["create"] = (context, input) => ({
    Program() {
      const { project, file } = input;

      if (!project.selected.has(file)) return;

      const module = readModule(project, file);

      if (!module) return;

      const facts = module[key];

      if (!facts) throw new TypeError(`Provide ${key} in the module index for "${file}".`);

      for (const at of facts) {
        const message = check(at, input);

        if (message !== undefined) reportAt(context, { at, message: diagnosticMessage(message) });
      }
    },
  });

  return withRelatedFiles(create, []);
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
