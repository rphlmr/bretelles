import { isNode, type Node } from "./expression.ts";

// Only track template names that hide a script binding. The native compiler
// retains responsibility for validating and interpreting the expression.
export type Scope = ReadonlySet<string>;

export function bind(names: Set<string>, pattern: unknown) {
  if (Array.isArray(pattern)) {
    for (const entry of pattern) bind(names, entry);

    return;
  }

  if (typeof pattern === "string") {
    names.add(pattern);
    return;
  }

  if (!isNode(pattern)) return;

  switch (pattern.type) {
    case "Identifier":
      bind(names, pattern.name);
      break;
    case "AssignmentPattern":
      bind(names, pattern.left);
      break;
    case "RestElement":
      bind(names, pattern.argument);
      break;
    case "ArrayPattern":
      bind(names, pattern.elements);
      break;
    case "ObjectPattern":
      bind(names, pattern.properties);
      break;
    case "Property":
    case "ObjectProperty":
      bind(names, pattern.value);
      break;
    case "VariableDeclaration":
      bind(names, pattern.declarations);
      break;
    case "VariableDeclarator":
    case "ClassDeclaration":
    case "FunctionDeclaration":
      bind(names, pattern.id);
      break;
    case "ConstTag":
      bind(names, pattern.declaration);
      break;
    case "SnippetBlock":
      bind(names, pattern.expression);
      break;
    case "LetDirective":
      bind(names, pattern.expression ?? pattern.name);
      break;
  }
}

function extend(scope: Scope, patterns: unknown) {
  const names = new Set(scope);
  bind(names, patterns);

  return names;
}

export function scopeFor({ node, key, scope }: { node: Node; key: string; scope: Scope }): Scope {
  switch (node.type) {
    case "ArrowFunctionExpression":
    case "FunctionExpression":
    case "ObjectMethod":
    case "FunctionDeclaration":
      return extend(scope, [node.id, node.params]);
    case "CatchClause":
      return extend(scope, node.param);
    case "VariableDeclarator":
      if (key === "id") return extend(scope, node.id);

      break;
    case "BlockStatement":
    case "Program":
      return extend(scope, node.body);
    // Svelte block variables are visible in their body, never in the
    // expression that creates them or in an each block's fallback.
    case "EachBlock":
      if (key === "body" || key === "context" || key === "key")
        return extend(scope, [node.context, node.index]);

      break;
    case "AwaitBlock":
      if (key === "then" || key === "value") return extend(scope, node.value);

      if (key === "catch" || key === "error") return extend(scope, node.error);

      break;
    case "SnippetBlock":
      return extend(scope, [node.parameters, node.expression]);
    case "Fragment":
      if (key === "nodes") return extend(scope, node.nodes);

      break;
    case "Component":
    case "SlotElement":
    case "SvelteComponent":
      if (key === "fragment") return extend(scope, node.attributes);

      break;
    case "LetDirective":
      return extend(scope, node);
  }

  return scope;
}
