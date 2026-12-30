import type {
  ElementNode,
  ExpressionNode,
  SimpleExpressionNode,
  TemplateChildNode,
} from "@vue/compiler-dom";
import { decodeHTMLAttribute, decodeHTML } from "entities/decode";
import type { Document } from "./document.ts";
import { peer } from "./peer.ts";
import { readTemplate } from "./template.ts";
import { bind, type Scope } from "./scope.ts";

// Vue wraps expressions in one character of context for Babel. HTML entities are
// already decoded in expression.content, but the diagnostic belongs to the raw text.
function expressionOffsets(exp: SimpleExpressionNode, container: SimpleExpressionNode = exp) {
  const { start, source } = container.loc;
  const base = exp.loc.start.offset - 1;

  if (source === container.content) return (value: number) => base + value;

  // The range of a dynamic directive argument includes its surrounding
  // brackets. Babel's opening parenthesis already accounts for the first one.
  if (source === `[${container.content}]`) return (value: number) => start.offset + value;

  const offsets: number[] = [];
  const decode =
    decodeHTMLAttribute(source) === container.content ? decodeHTMLAttribute : decodeHTML;
  let decoded = "";

  for (const match of source.matchAll(/&(?:#[xX][\da-fA-F]+|#\d+|[a-zA-Z][\da-zA-Z]*);?|[\s\S]/g)) {
    const raw = match[0];
    const chunk = raw[0] === "&" ? decode(raw) : raw;

    for (let i = 0; i < chunk.length; i++) offsets.push(match.index + i);

    decoded += chunk;
  }

  if (decoded !== container.content)
    throw new Error("Cannot map the decoded Vue expression to its source.");

  offsets.push(source.length);

  // v-for's subexpressions have offsets in the decoded parent expression.
  return (value: number) => start.offset + (offsets[base - start.offset + value] ?? source.length);
}

export function readVue(document: Document) {
  const { parse, NodeTypes } = peer("@vue/compiler-dom");
  const root = parse(document.text, {
    parseMode: "sfc",
    comments: true,
    prefixIdentifiers: true,
    expressionPlugins: ["typescript"],
  });
  const roles = new Set<string>();

  function expression(
    exp: ExpressionNode | undefined,
    options: { scope: Scope; container?: ExpressionNode | undefined },
  ) {
    if (exp?.type !== NodeTypes.SIMPLE_EXPRESSION || exp.isStatic) return;

    const { scope, container } = options;

    // Vue omits the Babel node for a single identifier.
    if (!exp.ast) {
      if (exp.ast === null && !scope.has(exp.content)) document.read(exp.content, null);

      return;
    }

    readTemplate({
      document,
      root: exp.ast,
      scope,
      region: { format: "vue", role: "template" },
      offset: expressionOffsets(
        exp,
        container?.type === NodeTypes.SIMPLE_EXPRESSION ? container : exp,
      ),
    });
  }

  function parameter(exp: ExpressionNode | undefined, scope: Set<string>) {
    if (exp?.type !== NodeTypes.SIMPLE_EXPRESSION) return;

    if (exp.ast && exp.ast.type === "ArrowFunctionExpression") bind(scope, exp.ast.params);
    else if (exp.ast === null) scope.add(exp.content);
  }

  function template(node: TemplateChildNode, outer: Scope = new Set()) {
    if (node.type === NodeTypes.COMMENT) {
      document.comment({ start: node.loc.start.offset, end: node.loc.end.offset });
    } else if (node.type === NodeTypes.INTERPOLATION) expression(node.content, { scope: outer });
    else if (node.type === NodeTypes.ELEMENT) {
      const scope = new Set(outer);
      const slot = new Set<string>();

      for (const prop of node.props) {
        if (prop.type !== NodeTypes.DIRECTIVE) continue;

        if (prop.forParseResult) {
          const { value, key, index } = prop.forParseResult;

          for (const name of [value, key, index]) parameter(name, scope);
        }

        if (prop.name === "slot") parameter(prop.exp, slot);
      }

      const [tag, member] = node.tag.split(".");

      if (tag && member && !scope.has(tag)) document.read(tag, member);

      for (const prop of node.props) {
        if (prop.type !== NodeTypes.DIRECTIVE) continue;

        expression(prop.arg, { scope });

        if (prop.forParseResult) {
          const { source, value, key, index } = prop.forParseResult;
          expression(source, { container: prop.exp, scope: outer });

          for (const name of [value, key, index]) expression(name, { container: prop.exp, scope });
        } else
          expression(prop.exp, {
            scope:
              prop.name === "if"
                ? outer
                : prop.name === "slot"
                  ? new Set([...scope, ...slot])
                  : scope,
          });
      }

      for (const binding of slot) scope.add(binding);

      for (const child of node.children) template(child, scope);
    }
  }

  function readBlock(node: ElementNode) {
    const attrs = new Map(
      node.props
        .filter((prop) => prop.type === NodeTypes.ATTRIBUTE)
        .map((attr) => [attr.name, attr]),
    );
    const lang = attrs.get("lang")?.value?.content;
    const src = attrs.get("src");

    if (node.tag === "template") {
      if (src || (lang && lang !== "html"))
        throw new Error("Cannot inspect an external or preprocessed Vue template.");

      template(node);

      return;
    }

    if (node.tag !== "script") return;

    const role = attrs.has("setup") ? "setup" : "normal";
    const region = { format: "vue", role } as const;

    if (roles.has(role)) throw new Error(`Duplicate Vue ${role} script.`);

    roles.add(role);

    if (src) {
      if (role === "setup" || !src.value?.content) throw new Error("Invalid Vue script src.");

      document.reference({
        kind: "import",
        region,
        start: src.loc.start.offset,
        literal: { value: src.value.content, start: src.value.loc.start.offset },
      });

      return;
    }

    const body = node.innerLoc;

    if (!body) throw new Error("Cannot locate Vue script.");

    document.script({ region, start: body.start.offset, end: body.end.offset, lang: lang ?? "js" });
  }

  for (const node of root.children) {
    if (node.type === NodeTypes.ELEMENT) readBlock(node);
    else if (node.type === NodeTypes.COMMENT) template(node);
  }
}
