import type { ComponentRegion } from "./positions.public.ts";
import type { Document } from "./document.ts";

import { isNode, literal, unwrap, type Node } from "./expression.ts";
import { elementScope, scopeFor, slotScopes, type Scope } from "./scope.ts";

// Svelte stores the referenced binding as a string on these nodes.
const namedBindings = new Set([
  "Component",
  "UseDirective",
  "TransitionDirective",
  "AnimateDirective",
]);

interface Template {
  document: Document;
  root: unknown;
  region: ComponentRegion;
  offset?: (value: number) => number;
  skip?: (node: Node) => boolean;
  scope?: ReadonlySet<string>;
}

export function readTemplate({
  document,
  root,
  region,
  offset = (value) => value,
  skip,
  scope = new Set<string>(),
}: Template) {
  const seen = new Set<object>();
  const members = new Set<Node>();

  function visit(value: unknown, outer: Scope) {
    if (!value || typeof value !== "object" || seen.has(value)) return;

    seen.add(value);

    if (Array.isArray(value)) {
      for (const child of value) visit(child, outer);

      return;
    }

    if (!isNode(value) || skip?.(value)) return;

    const node = value;
    const locals = elementScope(node, outer);

    function external(name: string) {
      if (locals.get(name) === "slot")
        document.conflicts.set(
          name,
          `The Svelte client and server can resolve "${name}" differently. Rename the let: alias or the namespace import.`,
        );

      return !locals.has(name);
    }

    // Record a.b.c once as a use of b on a. A dynamic key or a bare
    // namespace passed as an argument is an opaque selection.
    if (
      node.type === "MemberExpression" ||
      node.type === "OptionalMemberExpression" ||
      node.type === "JSXMemberExpression"
    ) {
      const base = unwrap(node.object);

      if (
        base &&
        (base.type === "Identifier" || base.type === "JSXIdentifier") &&
        typeof base.name === "string" &&
        external(base.name)
      ) {
        const key = node.computed
          ? literal(node.property)?.value
          : isNode(node.property)
            ? node.property.name
            : undefined;
        members.add(base);
        document.read(base.name, typeof key === "string" ? key : null);
      }
    } else if (
      node.type === "Identifier" &&
      typeof node.name === "string" &&
      !members.has(node) &&
      external(node.name)
    ) {
      document.read(node.name, null);
    } else if (namedBindings.has(node.type) && typeof node.name === "string") {
      const [name, member] = node.name.split(".");

      if (name && external(name)) document.read(name, member ?? null);
    }

    if (
      ["Comment", "AstroComment", "Block", "Line", "CommentBlock", "CommentLine"].includes(
        node.type,
      )
    ) {
      document.comment({ start: offset(node.start), end: offset(node.end) });

      return;
    }

    if (
      node.type === "ImportExpression" ||
      (node.type === "CallExpression" && node.callee?.type === "Import")
    ) {
      const specifier = literal(node.source ?? node.arguments?.[0]);
      document.reference({
        region,
        kind: "dynamic",
        start: offset(node.start),
        literal: specifier && { start: offset(specifier.start), value: specifier.value },
      });
    }

    for (const [key, child] of Object.entries(node)) {
      if (
        !child ||
        typeof child !== "object" ||
        key === "loc" ||
        key === "parent" ||
        key === "metadata"
      )
        continue;

      if ((key === "property" || key === "key") && !node.computed && node.type !== "EachBlock")
        continue;

      // Destructuring declarations can run expressions in computed keys
      // and defaults. Their bindings are local to the surrounding scope.
      if (
        key === "typeAnnotation" ||
        key === "typeParameters" ||
        key === "typeArguments" ||
        key === "label" ||
        (key === "id" && node.type !== "VariableDeclarator")
      )
        continue;

      const slots = key === "fragment" && slotScopes(node, locals);

      if (slots) {
        for (const slot of slots) visit(slot.nodes, slot.scope);
      } else visit(child, scopeFor({ node, key, scope: locals }));
    }
  }

  visit(root, new Map([...scope].map((name) => [name, "local"])));
}
