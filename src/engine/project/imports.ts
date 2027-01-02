import type { Checker } from "typescript/sync";
import * as ts from "typescript/ast";

import type { Dependency, Location, Phase, Selection } from "../model/contract.ts";
import type { CheckedModule } from "../rules/contract.ts";
import type { ImportRequest, ModuleInput, Origin, ResolvePhase } from "./adapter.ts";
import { literalValue } from "./literals.ts";
import { createLoaderReader } from "./loaders.ts";
import { accessKey, unwrap } from "./origins.ts";
import { readExports } from "./exports.ts";
import { createSyntaxReader } from "./syntax.ts";

interface ImportSite extends Pick<ImportRequest, "mode" | "phase" | "anchor"> {
  readonly node: ts.Node;
  readonly argument: ts.Node | undefined;
}

interface LiteralSite extends ImportRequest {
  readonly node: ts.Node;
}

function parentOutsideParens(expression: ts.Node) {
  let parent = expression.parent;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return parent;
}

/** Only explicit, standalone loads count. A binding can disappear during emit. */
function isSideEffectImport({ node, mode }: LiteralSite) {
  if (ts.isImportDeclaration(node)) {
    return !node.importClause && ts.isSourceFile(node.parent);
  }
  if (!ts.isCallExpression(node) || ts.isOptionalChain(node)) return false;

  let parent = parentOutsideParens(node);
  if (mode !== "require") {
    if (!ts.isAwaitExpression(parent)) return false;
    parent = parentOutsideParens(parent);
  }
  return ts.isExpressionStatement(parent) && ts.isSourceFile(parent.parent);
}

export function createImportReader(source: ts.SourceFile, checker: Checker) {
  const readLoader = createLoaderReader(source, checker);
  return function getImportSite(node: ts.Node): ImportSite | null {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const erased = ts.isImportDeclaration(node)
        ? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
        : node.isTypeOnly;

      return node.moduleSpecifier
        ? {
            node,
            argument: node.moduleSpecifier,
            mode: "module",
            phase: erased ? "type" : "runtime",
          }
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
      const callee = unwrap(node.expression);
      const argument = node.arguments[0] && unwrap(node.arguments[0]);
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        // The compiler records a module site only when the literal is the direct argument.
        const mode = argument === node.arguments[0] ? "module" : "import";
        return { node, argument, mode, phase: "runtime" };
      }

      const loader = readLoader(callee);
      if (loader) return { node, argument, mode: "require", phase: "runtime", ...loader };
    }

    return null;
  };
}

function getMember(node: ts.Identifier): string | null {
  const { parent } = node;

  if (ts.isQualifiedName(parent) && parent.left === node) {
    return parent.right.text;
  }

  return (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    parent.expression === node
    ? accessKey(parent)
    : null;
}

interface Namespace {
  readonly name: ts.Identifier;
  readonly phase: Phase;
  readonly selections: Selection[];
}

function readNamespaceUses(
  source: ts.SourceFile,
  context: { namespaces: Map<string, Namespace>; checker: Checker },
) {
  const { namespaces, checker } = context;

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
  const symbols = checker.getSymbolAtLocation(uses);
  const owners = new Map<number, Namespace>();

  for (const [index, use] of uses.entries()) {
    const namespace = namespaces.get(use.text);
    const symbol = symbols[index];

    if (symbol && namespace?.name === use) {
      owners.set(symbol.id, namespace);
    }
  }

  for (const [index, use] of uses.entries()) {
    const symbol = ts.isShorthandPropertyAssignment(use.parent)
      ? checker.getShorthandAssignmentValueSymbol(use.parent)
      : symbols[index];
    const namespace = symbol && owners.get(symbol.id);

    if (namespace && namespace.name !== use && !ts.isExportSpecifier(use.parent)) {
      namespace.selections.push({ name: getMember(use), phase: namespace.phase });
    }
  }
}

type Bindings = Map<string, Origin>;

interface CollectedEdge extends Dependency {
  readonly selections: Selection[];
  inlineTypes?: readonly Selection[];
  forwarded?: readonly (string | null)[];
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
    const member = {
      name: (item.propertyName ?? item.name).text,
      phase: item.isTypeOnly ? "type" : phase,
    } satisfies Selection;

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

/** Collect syntax and resolve in the importing file's compiler context without evaluating the module. */
export function readModule({
  file,
  source,
  checker,
  resolve,
  syntax,
  tsconfig,
  collectSideEffects,
  literals,
}: ModuleInput): CheckedModule {
  const edges = new Map<ts.Node, CollectedEdge>();
  const sideEffectImports = collectSideEffects ? new Set<string>() : undefined;
  const namespaces = new Map<string, Namespace>();
  const bindings: Bindings = new Map();
  const computed: CheckedModule["computed"][number][] = [];
  const sites: LiteralSite[] = [];
  const reader = syntax && createSyntaxReader({ file, source, checker, locate, request: syntax });

  function locate(node: ts.Node): Location {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));

    return { file, line: line + 1, column: character + 1 };
  }

  function collect({ node, argument, ...site }: ImportSite) {
    if (!argument || !ts.isStringLiteralLikeNode(argument)) {
      const call = ts.isCallExpression(node) && argument && !ts.isSpreadElement(argument);
      const kind = call ? (site.mode === "require" ? "require" : "import") : null;
      computed.push({ ...locate(node), kind });
      return;
    }
    sites.push({ node, literal: argument, ...site });
  }

  function record(request: LiteralSite, destination: ResolvePhase) {
    const { node, literal, phase } = request;
    const site = {
      ...locate(node),
      ...(tsconfig && { tsconfig }),
      specifier: literal.text,
    };
    const dependency: CollectedEdge = { ...site, ...destination(phase), phase, selections: [] };
    edges.set(node, dependency);
    if (
      sideEffectImports &&
      dependency.target &&
      phase === "runtime" &&
      isSideEffectImport(request)
    ) {
      sideEffectImports.add(dependency.target);
    }

    // Inline types can use a separate package entry while the statement still runs for side effects.
    const clause = getNamedClause(node);
    let typeDependency = dependency;

    if (phase === "runtime" && clause?.elements.some((item) => item.isTypeOnly)) {
      const typed = destination("type");

      // External leaves have null targets. A separately installed declaration provider is
      // still a type destination, just as it is for a standalone import type.
      const owner = typed.external?.package;
      if (
        typed.target !== dependency.target ||
        typed.resolution !== dependency.resolution ||
        (owner && owner !== dependency.external?.package)
      ) {
        typeDependency = { ...site, ...typed, phase: "type", selections: [] };
        // Preserve the statement's names without moving a binding off its resolved edge.
        dependency.inlineTypes = typeDependency.selections;
        edges.set(clause, typeDependency);
      }
    }

    readSelections({ node, dependency, typeDependency, bindings, namespaces });
  }

  const readImport = createImportReader(source, checker);
  function visit(node: ts.Node) {
    if (
      literals &&
      (ts.isStringLiteralLikeNode(node) ||
        ts.isTemplateExpression(node) ||
        ts.isTemplateLiteralTypeNode(node))
    ) {
      const value = literalValue(node, source);
      if (value !== undefined) {
        literals.push({
          ...locate(node),
          kind: ts.isStringLiteralLikeNode(node) ? "string" : "template-prefix",
          value,
          arrayElement: ts.isArrayLiteralExpression(parentOutsideParens(node)),
        });
      }
    }
    reader?.visit(node);
    const site = readImport(node);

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

  readNamespaceUses(source, { namespaces, checker });

  const { properties, ...exports } = readExports({ source, checker, locate, bindings, edges });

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
  const forwarded = new Map<Dependency, Set<string | null>>();
  for (const { dependency, member, derived } of [...exports.forwards, ...properties]) {
    if (derived || member.phase === "type") continue;
    const names = forwarded.get(dependency) ?? new Set<string | null>();
    names.add(member.name);
    forwarded.set(dependency, names);
  }

  for (const dependency of dependencies) {
    const names = forwarded.get(dependency);
    if (names) dependency.forwarded = Object.freeze([...names]);
    for (const selection of dependency.selections) {
      Object.freeze(selection);
    }

    if (dependency.external) Object.freeze(dependency.external);
    Object.freeze(dependency.selections);
    Object.freeze(dependency);
  }

  return {
    file,
    dependencies,
    ...(sideEffectImports && { sideEffectImports }),
    computed,
    ...exports,
    ...(reader ? { syntax: reader.finish(edges) } : {}),
  };
}
