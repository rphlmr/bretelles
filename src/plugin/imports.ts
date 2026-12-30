import { importers, withRelatedFiles } from "./scope.public.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import type { Dependency } from "../engine/model/contract.public.ts";
import type { NativeContext, RuleFactory, SyntaxNode } from "./contract.ts";
import type { ImportPaths, ImportRequest } from "./modules.public.ts";
import { diagnosticMessage, scopedMessage } from "./diagnostics.public.ts";
import { staticName, stringLiteral } from "./call-target.ts";

/**
 * One visit per declaration and resolved target. The declaration determines the phase.
 * `import { type T }` can retain a runtime side effect. For individual members use `noImports`.
 */
export type ImportSite = ImportPaths &
  ImportRequest &
  Required<Pick<ImportRequest, "kind" | "phase">>;

function isNode(value: unknown): value is SyntaxNode {
  return (
    value !== null && typeof value === "object" && "type" in value && typeof value.type === "string"
  );
}

function attributeValue(entry: SyntaxNode | undefined) {
  return isNode(entry?.value) ? entry.value : undefined;
}

function explicitMode(node: SyntaxNode) {
  // TS import types use a nested options object. Static imports and exports
  // provide the same attributes as a flat list.
  const options =
    node.type === "TSImportType"
      ? node.options?.properties?.find((property) => {
          const key = staticName(property.key, property.computed);
          return key === "with" || key === "assert";
        })
      : undefined;
  const attributes = node.attributes ?? attributeValue(options)?.properties;
  const mode = attributes?.find(
    (entry) => staticName(entry.key, entry.computed) === "resolution-mode",
  );
  const value = stringLiteral(attributeValue(mode));

  return value === "import" || value === "require" ? value : undefined;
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
      const specifier = stringLiteral(source);

      if (!specifier) return;

      const start = targetNode.loc?.start;
      const resolutionMode = explicitMode(node);
      const request = {
        from,
        specifier,
        kind,
        ...(start && { specifierAt: { file: from, line: start.line, column: start.column + 1 } }),
        ...(resolutionMode && { resolutionMode }),
      };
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
            message: incoming ? scopedMessage(context, { file: from, start, message }) : message,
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
