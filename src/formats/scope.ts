import { isNode, type Node } from "./expression.ts";

// Only track template names that hide a script binding. The native compiler
// retains responsibility for validating and interpreting the expression.
type Binding = "local" | "slot";
export type Scope = ReadonlyMap<string, Binding>;

function bind(names: Map<string, Binding>, pattern: unknown) {
  if (Array.isArray(pattern)) {
    for (const entry of pattern) bind(names, entry);

    return;
  }

  if (typeof pattern === "string") {
    names.set(pattern, "local");
    return;
  }

  if (!isNode(pattern)) return;

  switch (pattern.type) {
    case "Identifier":
      bind(names, pattern.name);
      break;
    // Svelte 5 can emit different client and server bindings for let:
    // defaults and array rest. Defer the decision until a namespace is read.
    case "AssignmentExpression":
    case "SpreadElement":
      uncertain(names, pattern.left ?? pattern.argument);
      break;
    case "AssignmentPattern":
      bind(names, pattern.left);
      break;
    case "RestElement":
      bind(names, pattern.argument);
      break;
    case "ArrayExpression":
    case "ArrayPattern":
      bind(names, pattern.elements);
      break;
    case "ObjectExpression":
      if (Array.isArray(pattern.properties))
        for (const prop of pattern.properties)
          bind(names, isNode(prop) && prop.type === "SpreadElement" ? prop.argument : prop);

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
  const names = new Map(scope);
  bind(names, patterns);

  return names;
}

// A binding that already hides an import in the enclosing scope is
// unaffected by differences between the client and server compilers.
function uncertain(names: Map<string, Binding>, patterns: unknown) {
  for (const name of extend(new Map(), patterns).keys())
    if (!names.has(name)) names.set(name, "slot");
}

const components = new Set(["Component", "SvelteComponent", "SvelteSelf"]);

function slotName(node: unknown) {
  if (!isNode(node)) return;

  const value = node.attributes?.find((a) => a.type === "Attribute" && a.name === "slot")?.value;
  const text: unknown = Array.isArray(value) ? value[0] : undefined;

  return isNode(text) && typeof text.data === "string" ? text.data : undefined;
}

// Direct snippets are props. They are in scope in the component's
// attributes and close over the outer scope, independently of its slots.
export function elementScope(node: Node, scope: Scope) {
  const component = components.has(node.type);
  let outer = scope;

  if (component && isNode(node.fragment) && Array.isArray(node.fragment.nodes)) {
    const snippets = node.fragment.nodes.filter(
      (child: unknown) => isNode(child) && child.type === "SnippetBlock",
    );

    if (snippets.length) outer = extend(scope, snippets);
  }

  if (!node.attributes?.some((attr) => attr.type === "LetDirective")) return outer;

  if (slotName(node) || node.type === "SvelteFragment") return extend(outer, node.attributes);

  if (component) return outer;

  const names = new Map(outer);
  uncertain(names, node.attributes);

  return names;
}

export function slotScopes(node: Node, scope: Scope) {
  if (!components.has(node.type) || !isNode(node.fragment) || !Array.isArray(node.fragment.nodes))
    return;

  const slots = Map.groupBy(node.fragment.nodes, (child: unknown) =>
    isNode(child) && child.type === "SnippetBlock" ? null : (slotName(child) ?? "default"),
  );

  return Array.from(slots, ([name, nodes]) => {
    if (name === null) return { nodes, scope };

    const names = extend(scope, nodes);

    // The parent owns let: only for its implicit default slot. With an
    // explicit slot="default", the server instead takes the child's bindings.
    if (name === "default") {
      if (nodes.some((child) => slotName(child) === "default")) uncertain(names, node.attributes);
      else bind(names, node.attributes);
    }

    for (const child of nodes) {
      if (!isNode(child) || !child.attributes?.some((attr) => attr.type === "LetDirective"))
        continue;

      if (slotName(child) || child.type === "SvelteFragment") bind(names, child.attributes);
      else if (!components.has(child.type)) uncertain(names, child.attributes);
    }

    return { nodes, scope: names };
  });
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
    case "LetDirective":
      // The alias declaration itself is never a read of an outer namespace.
      return extend(scope, [...extend(new Map(), node).keys()]);
  }

  return scope;
}
