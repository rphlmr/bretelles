import type { NativeContext, Scope, SyntaxNode } from "./contract.ts";

export function scopeOf(context: NativeContext, node: SyntaxNode): Scope {
  if (!context.sourceCode.getScope)
    throw new TypeError(
      "Use a JavaScript parser with scope information for callback and call checks.",
    );

  return context.sourceCode.getScope(node);
}

export function variable(context: NativeContext, node: SyntaxNode) {
  if (node.type !== "Identifier" || typeof node.name !== "string") return;

  for (let scope: Scope | null = scopeOf(context, node); scope; scope = scope.upper) {
    const found = scope.set.get(node.name);

    // Type aliases, interfaces and type parameters occupy the type namespace only.
    if (found && (!found.defs.length || found.defs.some(({ type }) => type !== "Type")))
      return found;
  }

  return undefined;
}

function isWrapper(node: SyntaxNode) {
  return (
    node.type === "ChainExpression" ||
    node.type === "ParenthesizedExpression" ||
    node.type === "TSAsExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSTypeAssertion" ||
    node.type === "TSInstantiationExpression"
  );
}

export function unwrap(input: SyntaxNode | null | undefined) {
  let node = input;

  while (node && isWrapper(node) && typeof node.expression === "object") node = node.expression;

  return node ?? undefined;
}

export function outerExpression(input: SyntaxNode) {
  let node = input;

  while (node.parent && isWrapper(node.parent) && node.parent.expression === node)
    node = node.parent;

  return node;
}

export function stringLiteral(node: SyntaxNode | undefined) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;

  if (node?.type === "TemplateLiteral" && node.expressions?.length === 0)
    return node.quasis?.[0]?.value.cooked ?? undefined;

  return undefined;
}

export function staticName(key: SyntaxNode | undefined, computed = false) {
  if (!computed && key?.type === "Identifier" && typeof key.name === "string") return key.name;

  return stringLiteral(key);
}

export function isFunction(node: SyntaxNode) {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

export function localFunction(context: NativeContext, node: SyntaxNode) {
  if (isFunction(node)) return node;

  // An overload or a type alias can precede the value in the same lexical binding.
  const definition = variable(context, node)?.defs.find(
    (entry) =>
      entry.type === "Variable" || (entry.type === "FunctionName" && isFunction(entry.node)),
  );

  if (definition?.type === "FunctionName") return definition.node;

  if (
    definition?.type !== "Variable" ||
    definition.parent?.kind !== "const" ||
    definition.node.id?.type !== "Identifier"
  )
    return;

  const init = unwrap(definition.node.init);

  return init && isFunction(init) ? init : undefined;
}

// Resolve the actual import so aliases match and shadowing stops at the nearest declaration.
export function importedCall(context: NativeContext, callee: SyntaxNode) {
  const member = callee.type === "MemberExpression";
  const identifier = member ? unwrap(callee.object) : callee;
  const definition =
    identifier &&
    variable(context, identifier)?.defs.find((entry) => entry.type === "ImportBinding");

  if (!definition) return;

  const { node, parent } = definition;
  const from = parent?.source?.value;

  if (typeof from !== "string" || parent?.importKind === "type" || node.importKind === "type")
    return;

  const imported = node.type === "ImportDefaultSpecifier" ? "default" : staticName(node.imported);

  if (member && node.type !== "ImportNamespaceSpecifier" && imported !== "default") return;

  const name = member ? staticName(callee.property, callee.computed) : imported;

  return name ? { from, name } : undefined;
}
