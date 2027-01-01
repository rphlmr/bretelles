import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { Checker } from "typescript/sync";
import * as ts from "typescript/ast";

import { getCalleeOrigin, unwrap } from "./origins.ts";

function isNodeModule(name: string | null) {
  return name === "module" || name === "node:module";
}

/** Stop at a declaration that actually binds a value, even if it shadows a loader. */
function followBinding(expression: ts.Expression, checker: Checker) {
  let value = unwrap(expression);
  let stable = true;
  const seen = new Set<ts.Node>();
  while (ts.isIdentifier(value)) {
    const binding = localBinding(value, checker);
    if (
      !binding ||
      !ts.isVariableDeclaration(binding) ||
      !ts.isIdentifier(binding.name) ||
      !binding.initializer ||
      seen.has(binding)
    ) {
      return { value, binding, stable };
    }
    seen.add(binding);
    stable &&= !!(binding.parent.flags & ts.NodeFlags.Const);
    value = unwrap(binding.initializer);
  }
  return { value, binding: undefined, stable };
}

function nodeImport(binding: ts.Node | undefined) {
  if (!binding) return null;
  const clause = ts.isImportSpecifier(binding)
    ? binding.parent.parent
    : ts.isNamespaceImport(binding)
      ? binding.parent
      : binding;
  if (!ts.isImportClause(clause) || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return null;
  const statement = clause.parent;
  if (
    !ts.isImportDeclaration(statement) ||
    !ts.isStringLiteralLikeNode(statement.moduleSpecifier) ||
    !isNodeModule(statement.moduleSpecifier.text)
  )
    return null;
  return ts.isImportSpecifier(binding) ? (binding.propertyName ?? binding.name).text : "default";
}

function isModuleObject(expression: ts.Expression, checker: Checker) {
  const { value, binding, stable } = followBinding(expression, checker);
  if (!stable) return false;
  const name = nodeImport(binding);
  if (name === "Module" || name === "default") return true;
  if (!ts.isCallExpression(value)) return false;
  const [specifier] = value.arguments;
  if (!specifier || !ts.isStringLiteralLikeNode(specifier) || !isNodeModule(specifier.text))
    return false;
  const load = followBinding(value.expression, checker);
  return (
    load.stable && !load.binding && ts.isIdentifier(load.value) && load.value.text === "require"
  );
}

function isFactory(expression: ts.Expression, checker: Checker) {
  const { value, binding, stable } = followBinding(expression, checker);
  if (!stable) return false;
  if (ts.isPropertyAccessExpression(value)) {
    return value.name.text === "createRequire" && isModuleObject(value.expression, checker);
  }
  if (binding && ts.isBindingElement(binding) && ts.isObjectBindingPattern(binding.parent)) {
    const owner = binding.parent.parent;
    const name = binding.propertyName ?? binding.name;
    return (
      !binding.dotDotDotToken &&
      !binding.initializer &&
      !!name &&
      ts.isIdentifier(name) &&
      name.text === "createRequire" &&
      ts.isVariableDeclaration(owner) &&
      !!(owner.parent.flags & ts.NodeFlags.Const) &&
      !!owner.initializer &&
      isModuleObject(owner.initializer, checker)
    );
  }
  return nodeImport(binding) === "createRequire";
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

/** Prefilter identifiers before crossing the compiler boundary. A name alone never proves a load. */
function loaderCandidates(source: ts.SourceFile) {
  const names = new Set(["require"]);
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const value = unwrap(node.initializer);
      if (ts.isIdentifier(value) || ts.isCallExpression(value)) names.add(node.name.text);
    }
    node.forEachChild(visit);
  }
  if (
    source.text.includes("require") ||
    source.imports.some(
      (literal) => ts.isStringLiteralLikeNode(literal) && isNodeModule(literal.text),
    )
  )
    source.forEachChild(visit);
  return names;
}

/** Resolve by symbol so shadowing and aliases have the same meaning in both import readers. */
export function createLoaderReader(source: ts.SourceFile, checker: Checker) {
  const candidates = loaderCandidates(source);
  const commonJs = /\.c[jt]s$/.test(source.fileName);
  return function readLoader(callee: ts.Expression): { anchor?: string | null } | undefined {
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === "require") {
      const base = unwrap(callee.expression);
      return ts.isIdentifier(base) && base.text === "module" && !localBinding(base, checker)
        ? { anchor: "" }
        : undefined;
    }
    if (!ts.isCallExpression(callee) && !(ts.isIdentifier(callee) && candidates.has(callee.text)))
      return;
    const { value, binding, stable } = followBinding(callee, checker);
    if (!binding && ts.isIdentifier(value) && value.text === "require") {
      if (!stable) return { anchor: null };
      return commonJs ? { anchor: "" } : {};
    }
    if (ts.isCallExpression(value) && isFactory(value.expression, checker)) {
      return { anchor: stable ? factoryAnchor(value, checker) : null };
    }
    return undefined;
  };
}
