import * as ts from "typescript/ast";
import { SymbolFlags } from "typescript/sync";
import type { ModuleInput } from "./adapter.ts";
import type { GlobalAccess, ModuleFacts } from "../model/contract.public.ts";
import { readModule } from "./imports.ts";
import type { readDocument } from "../../formats/read.public.ts";

type Template = Pick<
  ReturnType<typeof readDocument>,
  "file" | "reads" | "conflicts" | "resolveTags"
>;
type Script = ModuleInput & { region: NonNullable<ModuleInput["region"]> };

// Preserve the compiler's distinction between ambient/type declarations and
// runtime values. Only look up names that actually cross a script boundary.
function bindings(script: ModuleInput | undefined) {
  const known = new Map<string, "namespace" | "value" | undefined>();
  return (name: string) => {
    if (!script) return;

    if (known.has(name)) return known.get(name);

    const { source, checker } = script;
    const symbol = checker.resolveName(name, SymbolFlags.Value, source, true);
    let bound: "namespace" | "value" | undefined;

    for (const item of symbol?.declarations ?? []) {
      const node = item.resolve();

      if (!node || node.flags & ts.NodeFlags.Ambient || ts.isTypeOnlyImportDeclaration(node))
        continue;

      bound = ts.isNamespaceImport(node) ? "namespace" : "value";
      break;
    }

    known.set(name, bound);

    return bound;
  };
}

// The global reader already excludes child-local bindings, parameters and
// property names. It records both 'a.b' and 'a' at one site, keep the member.
function inheritedReads(globals: readonly GlobalAccess[]) {
  const sites = new Map<string, GlobalAccess>();

  for (const access of globals) {
    const key = JSON.stringify([access.line, access.column, access.path[0]]);

    if ((sites.get(key)?.path.length ?? 0) < access.path.length) sites.set(key, access);
  }

  const reads = new Map<string, Set<string | null>>();

  for (const {
    path: [name, member],
  } of sites.values()) {
    if (!name) continue;

    const members = reads.get(name) ?? new Set<string | null>();
    members.add(member ?? null);
    reads.set(name, members);
  }

  return reads;
}

// Scope flows from a normal Vue or module Svelte script into its inner
// script. A browser script in Astro never captures the frontmatter.
export function readScripts(scripts: readonly Script[], template: Template) {
  const outer = scripts.find(({ region }) => region.role === "normal" || region.role === "module");
  const inner = scripts.find(({ region }) => region.role === "setup" || region.role === "instance");
  const parts = new Map<Script, ModuleFacts>();
  const componentReads = (name: string, usage?: "namespace") => {
    const conflict = template.conflicts.get(name);

    if (usage === "namespace" && conflict)
      throw new Error(`Cannot inspect ${template.file}. ${conflict}`);

    return template.reads.get(name);
  };

  const parent = bindings(outer);
  const local = bindings(inner);
  template.resolveTags?.((name) => local(name) ?? parent(name));

  if (outer && inner) {
    const child = readModule({ ...inner, componentReads, inheritedRequire: !!parent("require") });
    const inherited = inheritedReads(child.globals);
    parts.set(inner, {
      ...child,
      globals: child.globals.filter(({ path }) => !path[0] || !parent(path[0])),
    });
    parts.set(
      outer,
      readModule({
        ...outer,
        componentReads(name, usage) {
          const cross = inherited.get(name);

          if (!template.reads.has(name) && !template.conflicts.has(name)) return cross;

          if (local(name)) return cross;

          const uses = componentReads(name, usage);

          if (!uses) return cross;

          return cross ? new Set([...cross, ...uses]) : uses;
        },
      }),
    );
  }

  return scripts.map((script) => {
    const role = script.region.role;
    const visible = role !== "client" && role !== "normal";

    return parts.get(script) ?? readModule(visible ? { ...script, componentReads } : script);
  });
}
