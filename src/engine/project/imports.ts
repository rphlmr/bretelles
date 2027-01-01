import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { Checker } from "typescript/sync";
import * as ts from "typescript/ast";

import type { Dependency, Location, Phase, Selection } from "../model/contract.ts";
import type { CheckedModule } from "../rules/contract.ts";
import type { ImportRequest, ModuleInput, Origin, ResolvePhase } from "./adapter.ts";
import { getCalleeOrigin } from "./origins.ts";
import { readExports } from "./exports.ts";
import { createSyntaxReader } from "./syntax.ts";

interface ImportSite extends Pick<ImportRequest, "mode" | "phase" | "anchor"> {
  readonly node: ts.Node;
  readonly argument: ts.Node | undefined;
}

interface LiteralSite extends ImportRequest {
  readonly node: ts.Node;
}

function unwrap(expression: ts.Expression): ts.Expression {
  let node = expression;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertion(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function isNodeModule(name: string | null) {
  return name === "module" || name === "node:module";
}

function isFactory(expression: ts.Expression, checker: Checker) {
  const factory = unwrap(expression);
  if (ts.isIdentifier(factory)) {
    const origin = getCalleeOrigin(factory, checker);
    return origin?.name === "createRequire" && isNodeModule(origin.module);
  }
  if (!ts.isPropertyAccessExpression(factory) || factory.name.text !== "createRequire") {
    return false;
  }
  const base = unwrap(factory.expression);
  if (!ts.isIdentifier(base)) {
    return false;
  }
  return (
    checker.getSymbolAtLocation(base)?.declarations.some((item) => {
      const binding = item.resolve();
      if (!binding) {
        return false;
      }
      if (ts.isImportSpecifier(binding)) {
        const name = (binding.propertyName ?? binding.name).text;
        if (binding.isTypeOnly || (name !== "Module" && name !== "default")) {
          return false;
        }
      }
      const clause = ts.isImportSpecifier(binding)
        ? binding.parent.parent
        : ts.isNamespaceImport(binding)
          ? binding.parent
          : binding;
      if (!ts.isImportClause(clause) || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) {
        return false;
      }
      const statement = clause.parent;
      return (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteralLikeNode(statement.moduleSpecifier) &&
        isNodeModule(statement.moduleSpecifier.text)
      );
    }) ?? false
  );
}

function isAmbientVariable(variable: ts.VariableDeclaration) {
  for (let node: ts.Node = variable.parent; !ts.isSourceFile(node); node = node.parent) {
    if (
      (ts.isVariableStatement(node) || ts.isModuleDeclaration(node)) &&
      node.modifiers?.some(ts.isDeclareKeyword)
    ) {
      return true;
    }
  }
  return false;
}

function localBinding(callee: ts.Identifier, checker: Checker) {
  for (const item of checker.getSymbolAtLocation(callee)?.declarations ?? []) {
    if (/\.d\.[cm]?ts$/.test(item.path)) {
      continue;
    }
    const local = item.resolve();
    // In a CommonJS module with exports, TypeScript declares the implicit module on
    // the SourceFile itself. A shadowing parameter or variable has its own declaration.
    if (local && callee.text === "module" && ts.isSourceFile(local)) continue;
    if (
      !local ||
      ts.isTypeOnlyImportDeclaration(local) ||
      ts.isTypeAliasDeclaration(local) ||
      ts.isInterfaceDeclaration(local)
    ) {
      continue;
    }
    if (ts.isFunctionDeclaration(local) && !local.body) {
      continue;
    }
    if (ts.isVariableDeclaration(local) && isAmbientVariable(local)) {
      continue;
    }
    return local;
  }
  return undefined;
}

function isModuleMeta(value: ts.Expression, property: "url" | "filename") {
  const expression = unwrap(value);
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== property) return false;
  const meta = unwrap(expression.expression);
  return ts.isMetaProperty(meta) && meta.keywordToken === ts.SyntaxKind.ImportKeyword;
}

function factoryAnchor(factory: ts.CallExpression, checker: Checker): string | null {
  const argument = factory.arguments[0];
  if (!argument) return null;
  const base = unwrap(argument);
  if (isModuleMeta(base, "url") || isModuleMeta(base, "filename")) return "";
  if (ts.isIdentifier(base) && base.text === "__filename" && !localBinding(base, checker))
    return "";
  if (ts.isStringLiteralLikeNode(base)) {
    if (base.text.startsWith("file:")) return base.text;
    return isAbsolute(base.text) ? pathToFileURL(base.text).href : null;
  }
  if (!ts.isNewExpression(base) || !ts.isIdentifier(base.expression)) return null;
  const origin = getCalleeOrigin(base.expression, checker);
  if (origin?.name !== "URL" || (origin.module && !["node:url", "url"].includes(origin.module)))
    return null;
  const [path, url] = base.arguments ?? [];
  return path && ts.isStringLiteralLikeNode(path) && url && isModuleMeta(url, "url")
    ? path.text
    : null;
}

/** Skip symbol lookups for ordinary calls in files that cannot import a Node factory. */
export function createImportReader(source: ts.SourceFile, checker: Checker) {
  const factories = source.imports.some(
    (literal) => ts.isStringLiteralLikeNode(literal) && isNodeModule(literal.text),
  );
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
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        return { node, argument: node.arguments[0], mode: "module", phase: "runtime" };
      }

      const site = {
        node,
        argument: node.arguments[0],
        mode: "require",
        phase: "runtime",
      } as const;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "require") {
        const base = unwrap(callee.expression);
        return ts.isIdentifier(base) && base.text === "module" && !localBinding(base, checker)
          ? site
          : null;
      }

      let loader = callee;
      let stable = true;
      if (ts.isIdentifier(callee) && (factories || callee.text === "require")) {
        const local = localBinding(callee, checker);
        if (!local) return callee.text === "require" ? site : null;
        if (!ts.isVariableDeclaration(local) || !local.initializer) return null;
        loader = unwrap(local.initializer);
        stable = !!(local.parent.flags & ts.NodeFlags.Const);
      }
      if (factories && ts.isCallExpression(loader) && isFactory(loader.expression, checker)) {
        return { ...site, anchor: stable ? factoryAnchor(loader, checker) : null };
      }
    }

    return null;
  };
}

function getMember(node: ts.Identifier): string | null {
  const { parent } = node;

  if (ts.isQualifiedName(parent) && parent.left === node) {
    return parent.right.text;
  }

  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    return parent.name.text;
  }

  if (
    ts.isElementAccessExpression(parent) &&
    parent.expression === node &&
    ts.isStringLiteralLikeNode(parent.argumentExpression)
  ) {
    return parent.argumentExpression.text;
  }

  return null;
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
}: ModuleInput): CheckedModule {
  const edges = new Map<ts.Node, CollectedEdge>();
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

  function record({ node, literal, phase }: LiteralSite, destination: ResolvePhase) {
    const site = {
      ...locate(node),
      ...(tsconfig && { tsconfig }),
      specifier: literal.text,
    };
    const dependency: CollectedEdge = { ...site, ...destination(phase), phase, selections: [] };
    edges.set(node, dependency);

    // Inline types can use a separate package entry while the statement still runs for side effects.
    const clause = getNamedClause(node);
    let typeDependency = dependency;

    if (phase === "runtime" && clause?.elements.some((item) => item.isTypeOnly)) {
      const typed = destination("type");

      // External leaves both have null targets. Split distinct package owners, while keeping
      // an implementation and its own declaration provider (e.g. pg and @types/pg) together.
      const owner = typed.external?.package;
      const separatePackage =
        owner &&
        owner !== dependency.external?.package &&
        owner !== dependency.external?.declarationPackage;
      if (
        typed.target !== dependency.target ||
        typed.resolution !== dependency.resolution ||
        separatePackage
      ) {
        typeDependency = { ...site, ...typed, phase: "type", selections: [] };
        edges.set(clause, typeDependency);
      }
    }

    readSelections({ node, dependency, typeDependency, bindings, namespaces });
  }

  const readImport = createImportReader(source, checker);
  function visit(node: ts.Node) {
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

  const { properties, ...exports } = readExports({ source, locate, bindings, edges });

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
    computed,
    ...exports,
    ...(reader ? { syntax: reader.finish() } : {}),
  };
}
