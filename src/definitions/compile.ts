import type {
  FileRule,
  GlobalRule,
  ImportRule,
  ReachableImportRule,
  RegistryRule,
} from "../engine/rules/contract.ts";
import type { Rule, RuleSet } from "./rules.public.ts";
import type { createCoverage } from "./coverage.ts";
import { handleInvalidPromise } from "../engine/config/validation.public.ts";
import { assertRecord } from "./contract.ts";
import { selectorInfo } from "./selector-info.ts";

function identify<Definition extends Rule>(ruleId: string, definition: Definition) {
  const { kind: _kind, ...rule } = definition;

  return { ...rule, ruleId };
}

/** The engine owns field validation. Keep one reason per forbidden import, in caller order. */
export function compileRules(
  groups: readonly RuleSet[],
  inspection: {
    readonly coverage: ReturnType<typeof createCoverage> | undefined;
    readonly packageRules: Set<string> | undefined;
    readonly localCount: number;
  },
) {
  const seen = new Set<string>();
  const imports: ImportRule[] = [];
  const reachableImports: ReachableImportRule[] = [];
  const globals: GlobalRule[] = [];
  const forbiddenFiles: FileRule[] = [];
  const privateEntries: FileRule[] = [];
  const registries: RegistryRule[] = [];

  if (!Array.isArray(groups)) {
    handleInvalidPromise(groups);
    throw new Error("Provide an ordered list of rule groups in rules.");
  }

  for (const [index, group] of groups.entries()) {
    assertRecord(group, "rule group");

    for (const [id, definition] of Object.entries<Rule>(group)) {
      if (!/^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/.test(id)) {
        throw new Error(`Invalid rule id "${id}". Use a name such as "orders/no-storage".`);
      }

      if (seen.has(id)) {
        throw new Error(`Duplicate rule "${id}". Keep one definition per id.`);
      }

      seen.add(id);
      assertRecord(definition, `rules["${id}"]`);

      if ("ruleId" in definition) {
        throw new Error(`Use the key "${id}" as the rule id. Remove the ruleId field.`);
      }

      if (!definition.message) {
        throw new Error(`Explain how to fix "${id}" in its message.`);
      }

      if (
        definition.kind === "forbid-import" &&
        typeof definition.target === "function" &&
        selectorInfo(definition.target)?.resolvedPackages
      )
        inspection.packageRules?.add(id);

      const rule = inspection.coverage
        ? inspection.coverage.register({
            ruleId: id,
            rule: definition,
            origin: index < inspection.localCount ? "project" : "preset",
          })
        : definition;
      switch (rule.kind) {
        case "forbid-import":
          imports.push(identify(id, rule));
          break;
        case "forbid-reachable-import":
          reachableImports.push(identify(id, rule));
          break;
        case "forbid-global":
          globals.push(identify(id, rule));
          break;
        case "forbid-file":
          forbiddenFiles.push(identify(id, rule));
          break;
        case "keep-private":
          privateEntries.push(identify(id, rule));
          break;
        case "require-registration":
          registries.push(identify(id, rule));
          break;
        default:
          throw new Error(`Unknown kind for "${id}".`);
      }
    }
  }

  return { imports, globals, forbiddenFiles, privateEntries, registries, reachableImports };
}
