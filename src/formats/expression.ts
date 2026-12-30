// All three compilers expose JS expressions with ESTree or Babel import and comment nodes.
// Only traverse the template. Script bodies are analyzed independently by TypeScript.
export interface Node {
  readonly [key: string]: unknown;
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly name?: string | Node;
  readonly value?: unknown;
  readonly source?: Node;
  readonly callee?: Node;
  readonly arguments?: readonly Node[];
  readonly expressions?: readonly Node[];
  readonly expression?: Node;
  readonly quasis?: readonly { value: { cooked: string | null } }[];
  readonly openingElement?: Node;
  readonly closingElement?: Node;
  readonly attributes?: readonly Node[];
  readonly children?: readonly Node[];
  readonly selfClosing?: boolean;
}

export function isNode(value: unknown): value is Node {
  return !!value && typeof value === "object" && "type" in value && typeof value.type === "string";
}

const wrappers = new Set([
  "ParenthesizedExpression",
  "JSXExpressionContainer",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
]);

export function unwrap(input: unknown) {
  let node = isNode(input) ? input : undefined;

  while (node && wrappers.has(node.type)) node = node.expression;

  return node;
}

export function literal(input: unknown) {
  const node = unwrap(input);

  if (!node) return;

  const value =
    node.type === "TemplateLiteral" && !node.expressions?.length
      ? node.quasis?.[0]?.value.cooked
      : node.value;

  return typeof value === "string" ? { start: node.start, value } : undefined;
}
