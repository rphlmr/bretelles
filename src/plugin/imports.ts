import { importers, withRelatedFiles } from "./scope.public.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import type { Dependency } from "../engine/model/contract.public.ts";
import type { NativeContext, RuleFactory, SyntaxNode } from "./contract.ts";
import type { ImportPaths, ImportRequest } from "./modules.public.ts";
import { diagnosticMessage, scopedMessage } from "./diagnostics.public.ts";

/** One resolved import, including type imports and re-exports. */
export type ImportSite = ImportPaths & Required<ImportRequest>;

function literal(node: SyntaxNode) {
  if (typeof node.value === "string") return node.value;

  if (node.type === "TemplateLiteral" && node.expressions?.length === 0)
    return node.quasis?.[0]?.value.cooked;

  return;
}

function shadowed(context: NativeContext, node: SyntaxNode) {
  if (!context.sourceCode.getScope)
    throw new TypeError("Use a JavaScript parser with scope information for require().");

  for (
    let scope: ReturnType<typeof context.sourceCode.getScope> | null =
      context.sourceCode.getScope(node);
    scope;
    scope = scope.upper
  )
    if (scope.set.get("require")?.defs.length) return true;

  return false;
}

function typeOnly(node: SyntaxNode) {
  return node.importKind === "type" || node.exportKind === "type" || node.type === "TSImportType";
}

/**
 * Listen for native static imports, re-exports, literal import(), TS import types and unshadowed
 * require(). Unresolved and external paths are skipped. A project can supply its own resolver.
 * Return a message to flag the specifier or undefined to allow the import. A focused check
 * also visits importers of the selected modules under their own native configuration.
 * @example onImport(site => crossesBoundary(site, ["a/**", "b/**"]) ? "Private import." : undefined)
 */
export function onImport(visit: (site: ImportSite) => string | undefined): RuleFactory {
  assertVisitor(visit);
  function inspectSite(site: ImportSite) {
    const message = visit(site);
    return message === undefined ? undefined : diagnosticMessage(message);
  }

  const create: RuleFactory = (context, input) => {
    const from = input.file;
    function inspect({
      node,
      source = node.source,
      kind,
    }: {
      node: SyntaxNode;
      source?: SyntaxNode | null | undefined;
      kind: Dependency["kind"];
    }) {
      if (!source) return;

      const targetNode = source;
      const specifier = literal(source);

      if (!specifier) return;

      const request = { from, specifier, kind };
      function check(phase: Dependency["phase"], previous?: string) {
        const to = input.resolve({ ...request, phase });

        if (!to || to === previous) return to;

        const incoming =
          input.focused &&
          !input.project.selected.has(from) &&
          !input.project.selectedConsumers?.has(from);

        if (incoming && (!input.project.files.has(from) || !input.project.selected.has(to)))
          return to;

        const message = inspectSite({ ...request, phase, to });

        if (message)
          context.report({
            node: targetNode,
            message: incoming
              ? scopedMessage(context, { file: from, start: targetNode.loc?.start, message })
              : message,
          });

        return to;
      }
      const target = check(typeOnly(node) ? "type" : "runtime");

      if (node.specifiers?.some(typeOnly)) check("type", target);
    }

    return {
      ImportDeclaration: (node) => inspect({ node, kind: "import" }),
      ExportNamedDeclaration: (node) => inspect({ node, kind: "export" }),
      ExportAllDeclaration: (node) =>
        inspect({ node, kind: node.exported ? "namespace-export" : "export-all" }),
      ImportExpression: (node) => inspect({ node, kind: "dynamic" }),
      TSImportType: (node) =>
        inspect({
          node,
          source: node.source ?? node.argument?.literal ?? node.argument,
          kind: "type",
        }),
      TSImportEqualsDeclaration: (node) =>
        inspect({ node, source: node.moduleReference?.expression, kind: "import-equals" }),
      CallExpression(node) {
        if (
          node.callee?.type === "Identifier" &&
          node.callee.name === "require" &&
          node.arguments?.length === 1 &&
          !shadowed(context, node)
        )
          inspect({ node, source: node.arguments[0], kind: "require" });
      },
    };
  };

  return withRelatedFiles(create, importers);
}
