import type { Document } from "./document.ts";
import { peer } from "./peer.ts";
import { isNode, literal, type Node } from "./expression.ts";
import { readTemplate } from "./template.ts";

// https://mimesniff.spec.whatwg.org/#javascript-mime-type
const javascript =
  /^(?:(?:text|application)\/(?:x-)?(?:ecma|java)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i;

function staticAttribute(attr: Node | undefined) {
  if (!attr) return;

  if (attr.value == null) return "";

  const parsed = literal(attr.value);

  if (!parsed) {
    const key = typeof attr.name === "object" ? attr.name.name : undefined;
    throw new Error(
      `Cannot determine the script ${typeof key === "string" ? key : "attribute"} statically.`,
    );
  }

  return parsed.value;
}

export function readAstro(document: Document) {
  const { parse } = peer("@astrojs/compiler-rs");
  const { ast, diagnostics } = parse(document.text);
  const error = diagnostics.find((item) => item.severity === "error");

  if (error) throw new Error(error.text);

  const { frontmatter, body, comments }: Record<string, unknown> = ast;

  if (!isNode(frontmatter) || !Array.isArray(body)) throw new Error("Missing Astro syntax tree.");

  if (frontmatter.end > frontmatter.start) {
    const { end } = frontmatter;
    // compiler-rs includes whitespace before the opening fence in frontmatter.start.
    const start = /^\s*---/.exec(document.text)?.[0].length;

    if (start === undefined || document.text.slice(end - 3, end) !== "---")
      throw new Error("Cannot locate Astro frontmatter.");

    document.script({
      region: { format: "astro", role: "server" },
      lang: "ts",
      start,
      end: end - 3,
    });
  }

  let ordinal = 0;
  const template = { format: "astro", role: "template" } as const;
  function script(node: Node) {
    const open = node.openingElement;

    if (!open || typeof open.name !== "object" || open.name.name !== "script") return false;

    // eslint-plugin-astro also allocates a virtual slot for a paired script
    // with an external src. JSON, import maps and self-closing tags have none.
    const attribute = (name: string) =>
      open.attributes?.find((attr) => typeof attr.name === "object" && attr.name.name === name);
    const kind = attribute("type");
    const type = kind?.value;

    const slot = !!(
      !open.selfClosing &&
      node.children?.length &&
      !(isNode(type) && type.type === "Literal" && /json$|importmap/i.test(String(type.value)))
    );

    if (slot) ordinal++;

    // define:vars and other expressions on the tag execute in the template.
    readTemplate({ document, root: open.attributes, region: template });

    // compiler-rs also returns JSXText for executable types such as
    // type={"module"} or type="MODULE". Keep data blocks opaque.
    const mime = staticAttribute(kind)?.trim().toLowerCase();

    const region = { format: "astro", role: "client" } as const;
    const src = attribute("src");
    const data = !!mime && mime !== "module" && !javascript.test(mime);

    if ((data || src) && slot && node.closingElement)
      document.inactive.push({ ordinal, start: open.end, end: node.closingElement.start });

    if (data) return true;

    if (src) {
      document.reference({
        kind: "import",
        region,
        start: src.start,
        literal: literal(src.value),
      });
    } else if (node.closingElement) {
      document.script({
        region,
        lang: staticAttribute(attribute("lang")) ?? "ts",
        start: open.end,
        end: node.closingElement.start,
        ordinal,
        moduleExports: false,
      });
    }

    return true;
  }

  readTemplate({
    document,
    root: [body, comments],
    region: template,
    skip: script,
  });
}
