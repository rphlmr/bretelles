import type {
  ComponentNode,
  ElementNode,
  ExpressionNode,
  SimpleExpressionNode,
  TemplateChildNode,
} from "@vue/compiler-dom";
import { decodeHTMLAttribute, decodeHTML } from "entities/decode";
import type { Document, ResolveTags } from "./document.ts";
import { peer } from "./peer.ts";
import { readTemplate } from "./template.ts";

type Scope = ReadonlySet<string>;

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

export function readVue(document: Document): ResolveTags | undefined {
  const {
    parse,
    NodeTypes,
    ElementTypes,
    extractIdentifiers,
    BindingTypes,
    createTransformContext,
    resolveComponentType,
  } = peer("@vue/compiler-dom");
  const root = parse(document.text, {
    parseMode: "sfc",
    comments: true,
    prefixIdentifiers: true,
    expressionPlugins: ["typescript"],
  });
  const roles = new Set<string>();
  const tags: { node: ComponentNode; scope: Scope }[] = [];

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

    if (exp.ast === null) scope.add(exp.content);
    else if (exp.ast && exp.ast.type === "ArrowFunctionExpression")
      for (const param of exp.ast.params)
        for (const id of extractIdentifiers(param)) scope.add(id.name);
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

      if (node.tagType === ElementTypes.COMPONENT && node.tag.includes("."))
        tags.push({ node, scope });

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
              prop.name === "if" || prop.name === "else-if"
                ? outer
                : prop.name === "slot"
                  ? new Set([...scope, ...slot])
                  : scope,
          });
      }

      const children = slot.size ? new Set([...scope, ...slot]) : scope;

      for (const child of node.children) template(child, children);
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

  if (!roles.has("setup") || !tags.length) return;

  return (lookup) => {
    // Let Vue look up the exact, camelCase and PascalCase spellings. Namespace
    // imports have the highest priority. Only trust a match that still wins
    // if competing runtime declarations have that same priority.
    const context = (includeValues: boolean) =>
      createTransformContext(root, {
        inline: true,
        bindingMetadata: new Proxy(
          {},
          {
            get(_, name) {
              if (typeof name !== "string" || name === "__isScriptSetup" || name.includes("."))
                return;

              const binding = lookup(name);

              return binding && (includeValues || binding === "namespace")
                ? BindingTypes.SETUP_CONST
                : undefined;
            },
          },
        ),
      });
    const imports = context(false);
    const all = context(true);

    for (const { node, scope } of tags) {
      const resolved = resolveComponentType(node, imports);

      if (typeof resolved !== "string") continue;

      const [name, member] = resolved.split(".");

      if (!name || !member) continue;

      if (scope.has(name) || resolveComponentType(node, all) !== resolved)
        document.conflicts.set(
          name,
          `Vue can resolve <${node.tag}/> to different bindings for "${name}". Rename the competing binding or namespace import.`,
        );
      else document.read(name, member);
    }
  };
}
