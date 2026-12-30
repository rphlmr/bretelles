import * as ts from "typescript/ast";
import { SymbolFlags } from "typescript/sync";
import type { ModuleInput } from "./adapter.ts";
import type { GlobalAccess, ModuleFacts } from "../model/contract.public.ts";
import { readModule } from "./imports.ts";

type Reads = ReadonlyMap<string, ReadonlySet<string | null>>;
type Script = ModuleInput & { region: NonNullable<ModuleInput["region"]> };

// Preserve the compiler's distinction between ambient/type declarations and
// runtime values. Only look up names that actually cross a script boundary.
function bindings({ source, checker }: ModuleInput) {
  const known = new Map<string, boolean>();
  return (name: string) => {
    const cached = known.get(name);

    if (cached !== undefined) return cached;

    const symbol = checker.resolveName(name, SymbolFlags.Value, source, true);
    const bound = !!symbol?.declarations.some((item) => {
      const node = item.resolve();
      return node && !(node.flags & ts.NodeFlags.Ambient) && !ts.isTypeOnlyImportDeclaration(node);
    });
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
export function readScripts(scripts: readonly Script[], template: Reads) {
  const outer = scripts.find(({ region }) => region.role === "normal" || region.role === "module");
  const inner = scripts.find(({ region }) => region.role === "setup" || region.role === "instance");
  const parts = new Map<Script, ModuleFacts>();
  const componentReads = (name: string) => template.get(name);

  if (outer && inner) {
    const parent = bindings(outer);
    const local = bindings(inner);
    const child = readModule({ ...inner, componentReads, inheritedRequire: parent("require") });
    const inherited = inheritedReads(child.globals);
    parts.set(inner, {
      ...child,
      globals: child.globals.filter(({ path }) => !path[0] || !parent(path[0])),
    });
    parts.set(
      outer,
      readModule({
        ...outer,
        componentReads(name) {
          const cross = inherited.get(name);
          const uses = componentReads(name);

          if (!uses || local(name)) return cross;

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
