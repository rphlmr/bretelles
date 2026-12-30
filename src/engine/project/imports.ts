import { createSyntaxReader } from "./syntax.ts";
import { readValues } from "./values.ts";
import type { ValueLookup } from "./symbols.ts";
import * as ts from "typescript/ast";

import type {
  Dependency,
  Location,
  Phase,
  Selection,
  ModuleFacts,
} from "../model/contract.public.ts";

import type { ImportRequest, ModuleInput, Origin, ResolvePhase } from "./adapter.ts";
import { readExports } from "./exports.ts";
import { getAccess, outerExpression, unwrapExpression } from "./origins.ts";

interface ImportSite {
  readonly node: ts.Node;
  readonly argument: ts.Node | undefined;
  readonly mode: ImportRequest["mode"];
  readonly phase: Phase;
}

interface LiteralSite extends ImportRequest {
  readonly node: ts.Node;
}

function getImportSite(node: ts.Node): ImportSite | null {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    const erased = ts.isImportDeclaration(node)
      ? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
      : node.isTypeOnly;

    return node.moduleSpecifier
      ? { node, argument: node.moduleSpecifier, mode: "module", phase: erased ? "type" : "runtime" }
      : null;
  }

  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return { node, argument: node.argument.literal, mode: "module", phase: "type" };
  }

  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return {
      node,
      argument: node.moduleReference.expression,
      mode: "require",
      phase: node.isTypeOnly ? "type" : "runtime",
    };
  }

  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const dynamic = callee.kind === ts.SyntaxKind.ImportKeyword;

    if (!dynamic && !(ts.isIdentifier(callee) && callee.text === "require")) return null;

    const first = node.arguments[0];
    const argument = first && unwrapExpression(first);
    // Wrapped dynamic import arguments have no entry in TS's module cache.
    const mode = dynamic ? (first === argument ? "module" : "import") : "require";
    return { node, argument, mode, phase: "runtime" };
  }

  return null;
}

function namespaceSelection(node: ts.Identifier, phase: Phase): Selection {
  let cursor: ts.Node = node;
  let name: string | null = null;

  // Keep the first member of a qualified type name. A runtime typeof is an expression.
  while (ts.isQualifiedName(cursor.parent) && cursor.parent.left === cursor) {
    name ??= cursor.parent.right.text;
    cursor = cursor.parent;
  }

  if (ts.isTypeQueryNode(cursor.parent) || ts.isTypeReferenceNode(cursor.parent))
    return { name, phase: "type" };

  if (name !== null) return { name, phase };

  cursor = outerExpression(cursor);

  const { parent } = cursor;

  if (
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    parent.expression === cursor
  )
    name = getAccess(parent)?.key ?? null;

  return { name, phase };
}

interface Namespace {
  readonly name: ts.Identifier;
  readonly phase: Phase;
  readonly selections: Selection[];
}

function readNamespaceUses(
  source: ts.SourceFile,
  context: { namespaces: Map<string, Namespace>; valueSymbols: ValueLookup },
) {
  const { namespaces, valueSymbols } = context;

  if (namespaces.size === 0) {
    return;
  }

  const uses: ts.Identifier[] = [];

  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && namespaces.has(node.text)) {
      uses.push(node);
    }

    node.forEachChild(visit);
  }

  visit(source);

  // Symbol identity ignores shadowing parameters, labels and unrelated property names.
  const symbols = valueSymbols(uses);
  const owners = new Map<number, Namespace>();

  for (const [index, use] of uses.entries()) {
    const namespace = namespaces.get(use.text);
    const symbol = symbols[index];

    if (symbol && namespace?.name === use) {
      owners.set(symbol.id, namespace);
    }
  }

  for (const [index, use] of uses.entries()) {
    const symbol = symbols[index];
    const namespace = symbol && owners.get(symbol.id);

    if (!namespace || namespace.name === use || ts.isExportSpecifier(use.parent)) continue;

    // A type declaration can share a symbol with the imported namespace.
    if (
      (ts.isTypeAliasDeclaration(use.parent) || ts.isInterfaceDeclaration(use.parent)) &&
      use.parent.name === use
    )
      continue;

    namespace.selections.push(namespaceSelection(use, namespace.phase));
  }
}

type Bindings = Map<string, Origin>;

interface CollectedEdge extends Dependency {
  readonly selections: Selection[];
}

function getNamedClause(node: ts.Node) {
  if (ts.isImportDeclaration(node)) {
    const named = node.importClause?.namedBindings;

    return named && ts.isNamedImports(named) ? named : null;
  }

  return ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)
    ? node.exportClause
    : null;
}

function explicitMode(node: ts.Node) {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node) && !ts.isImportTypeNode(node))
    return;

  const value = node.attributes?.attributes.find(
    (entry) => entry.name.text === "resolution-mode",
  )?.value;

  if (
    value &&
    ts.isStringLiteralLikeNode(value) &&
    (value.text === "import" || value.text === "require")
  )
    return value.text;

  return undefined;
}

function describeImport(node: ts.Node): Pick<Dependency, "kind" | "namedOnly"> {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    const named = clause?.namedBindings;
    return {
      kind: "import",
      namedOnly:
        !clause?.name &&
        (!named ||
          (ts.isNamedImports(named) &&
            named.elements.every((item) => ts.isIdentifier(item.propertyName ?? item.name)))),
    };
  }

  if (ts.isExportDeclaration(node)) {
    return !node.exportClause
      ? { kind: "export-all", namedOnly: false }
      : ts.isNamespaceExport(node.exportClause)
        ? { kind: "namespace-export", namedOnly: false }
        : { kind: "export", namedOnly: true };
  }

  if (ts.isImportTypeNode(node)) return { kind: "type", namedOnly: false };

  if (ts.isImportEqualsDeclaration(node)) return { kind: "import-equals", namedOnly: false };

  return {
    kind:
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
        ? "dynamic"
        : "require",
    namedOnly: false,
  };
}

function readSelections({
  node,
  dependency,
  typeDependency,
  bindings,
  namespaces,
}: {
  node: ts.Node;
  dependency: CollectedEdge;
  typeDependency: CollectedEdge;
  bindings: Bindings;
  namespaces: Map<string, Namespace>;
}) {
  const { phase, selections } = dependency;

  function addMember(item: ts.ImportSpecifier | ts.ExportSpecifier) {
    const edge = item.isTypeOnly ? typeDependency : dependency;
    const member: Selection = {
      name: (item.propertyName ?? item.name).text,
      phase: item.isTypeOnly ? "type" : phase,
    };

    edge.selections.push(member);

    if (ts.isImportSpecifier(item)) {
      bindings.set(item.name.text, { dependency: edge, member });
    }
  }

  function addNamespace(name: ts.Identifier) {
    namespaces.set(name.text, { name, phase, selections });
    bindings.set(name.text, { dependency, member: { name: null, phase } });
  }

  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;

    if (clause?.name) {
      const member = { name: "default", phase };
      bindings.set(clause.name.text, { dependency, member });
      selections.push(member);
    }

    const named = clause?.namedBindings;

    if (named && ts.isNamespaceImport(named)) {
      addNamespace(named.name);
    } else if (named) {
      for (const item of named.elements) {
        addMember(item);
      }
    }
  } else if (
    ts.isExportDeclaration(node) &&
    node.exportClause &&
    ts.isNamedExports(node.exportClause)
  ) {
    for (const item of node.exportClause.elements) {
      addMember(item);
    }
  } else if (ts.isImportEqualsDeclaration(node)) {
    addNamespace(node.name);
  } else if (ts.isImportTypeNode(node) && node.qualifier) {
    let member = node.qualifier;

    while (ts.isQualifiedName(member)) {
      member = member.left;
    }

    selections.push({ name: member.text, phase });
  } else {
    selections.push({ name: null, phase });
  }
}

function location({ file, source }: ModuleInput) {
  return (node: ts.Node): Location => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return { file, line: line + 1, column: character + 1 };
  };
}

function collectDependencies(input: ModuleInput, inspect?: (node: ts.Node) => void) {
  const { file, source, checker, resolve } = input;
  const locate = location(input);
  const edges = new Map<ts.Node, Dependency>();
  const namespaces = new Map<string, Namespace>();
  const bindings: Bindings = new Map();
  const computed: ModuleFacts["computed"][number][] = [];
  const sites: LiteralSite[] = [];

  function collect({ node, argument, phase, mode }: ImportSite) {
    // Match the native listener. A locally bound require is an ordinary function call.
    if (mode === "require" && ts.isCallExpression(node)) {
      if (input.inheritedRequire) return;

      const symbol = checker.getSymbolAtLocation(node.expression);

      if (symbol?.declarations.some((item) => !/\.d\.[cm]?ts$/.test(item.path))) return;
    }

    if (!argument || !ts.isStringLiteralLikeNode(argument)) {
      const call = ts.isCallExpression(node) && argument && !ts.isSpreadElement(argument);
      const kind = call ? (mode === "require" ? "require" : "import") : null;
      computed.push({ ...locate(node), kind });
      return;
    }

    sites.push({ node, literal: argument, mode, phase });
  }

  function record({ node, literal, phase }: LiteralSite, destination: ResolvePhase) {
    const resolutionMode = explicitMode(node);
    const dependency: CollectedEdge = {
      ...locate(node),
      ...destination(phase),
      ...describeImport(node),
      specifier: literal.text,
      specifierAt: locate(literal),
      ...(input.region && { region: input.region }),
      ...(resolutionMode && { resolutionMode }),
      phase,
      selections: [],
    };
    edges.set(node, dependency);

    // Inline types can use a separate package entry while the statement still runs for side effects.
    const clause = getNamedClause(node);
    let typeDependency = dependency;

    if (phase === "runtime" && clause?.elements.some((item) => item.isTypeOnly)) {
      const typed = destination("type");

      if (typed.target !== dependency.target || typed.resolution !== dependency.resolution) {
        typeDependency = { ...dependency, ...typed, phase: "type", selections: [] };
        edges.set(clause, typeDependency);
      }
    }

    readSelections({ node, dependency, typeDependency, bindings, namespaces });
  }

  function visit(node: ts.Node) {
    inspect?.(node);
    const site = getImportSite(node);

    if (site) {
      collect(site);
    }

    node.forEachChild(visit);
  }

  visit(source);
  // Resolve together, then record in source order before linking namespace uses and exports.
  const destinations = resolve(sites);

  for (const [index, site] of sites.entries()) {
    const destination = destinations[index];

    if (!destination) {
      throw new Error(`Missing resolution for ${site.literal.text} in ${file}.`);
    }

    record(site, destination);
  }

  readNamespaceUses(source, { namespaces, valueSymbols: input.valueSymbols });

  if (input.componentReads)
    for (const [local, namespace] of namespaces) {
      if (namespace.phase !== "runtime") continue;

      for (const name of input.componentReads(local, "namespace") ?? [])
        namespace.selections.push({ name, phase: "runtime" });
    }

  const { exports, publicName } = readExports({ source, locate, bindings, edges });

  for (const { dependency, member } of exports.forwards) {
    if (member.name === null) {
      const namespace = [...namespaces.values()].find(
        (item) => item.selections === dependency.selections,
      );
      namespace?.selections.push(member);
    }
  }

  // Namespace reads and public forwards can still add selections until this point.
  const dependencies = [...edges.values()];

  for (const dependency of dependencies) {
    for (const selection of dependency.selections) {
      Object.freeze(selection);
    }

    Object.freeze(dependency.selections);
    Object.freeze(dependency);
  }

  return { dependencies, computed, exports, publicName, bindings, locate };
}

/** Observe dependencies in the caller's compiler context without evaluating its other syntax. */
export function readDependencies(input: ModuleInput) {
  return collectDependencies(input).dependencies;
}

/** Collect syntax and resolve in the importing file's compiler context without evaluating the module. */
export function readModule(input: ModuleInput): ModuleFacts {
  const { file, source } = input;
  const syntax = createSyntaxReader({ ...input, locate: location(input) });
  const { dependencies, computed, exports, publicName, bindings, locate } = collectDependencies(
    input,
    syntax.visit,
  );

  return {
    file,
    dependencies,
    computed,
    ...exports,
    ...syntax.finish(),
    ...readValues({ source, locate, bindings, publicName, sources: input.sources }),
  };
}
