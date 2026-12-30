import { readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import type { ResolvedModule } from "typescript/sync";
import { formatFor, type Format } from "../../formats/contract.public.ts";
import {
  readDocument,
  mergeComments,
  type Reference,
  type Script,
} from "../../formats/read.public.ts";
import type { Dependency, ModuleFacts, Source } from "../model/contract.public.ts";
import type { ModuleInput, Project } from "./adapter.ts";
import { readDependencies } from "./imports.ts";
import { readScripts } from "./component-scopes.ts";

type Document = ReturnType<typeof readDocument>;
interface Component {
  readonly format: Format["name"];
  readonly edited: boolean;
  readonly document: Document;
  readonly scripts: Map<string, Script>;
  readonly references: Reference[];
  readonly links?: string;
}

interface Options {
  project: Project;
  sources: ReadonlyMap<string, Source>;
  formats: readonly Format[];
  edits: Readonly<Record<string, string>> | undefined;
  signal: AbortSignal | undefined;
}

/** Give each script an independent compiler root. The physical path remains the only graph node. */
export function prepareComponents({ project, sources, formats, edits, signal }: Options) {
  const components = new Map<string, Component>();
  const virtual = new Map<string, string>();
  const targets = new Map<string, string>();
  const originals = new Map<string, string>();
  const { root } = project;

  function add(input: { file: string; lang: string; code: string }) {
    let index = 0;
    let path: string;

    do {
      path = `${input.file}.__bretelles_${index++}.${input.lang}`;
    } while (virtual.has(join(root, path)) || project.isFile(join(root, path)));

    virtual.set(join(root, path), input.code);
    originals.set(join(root, path), input.file);

    return path;
  }

  for (const { file, analyzed, importsOnly, pathOnly } of sources.values()) {
    const format = formatFor(file, formats);

    if (!format) continue;

    signal?.throwIfAborted();

    // TypeScript resolves arbitrary extensions through adjacent name.d.extension.ts files.
    // Preserve real declarations, including their types, when present.
    const marker = join(root, `${file.slice(0, -extname(file).length)}.d.${format}.ts`);
    targets.set(marker, file);

    if (!project.isFile(marker)) virtual.set(marker, "export {};");

    if (pathOnly || (!analyzed && !importsOnly)) continue;

    const edited = !!edits && Object.hasOwn(edits, file);
    const text = edited ? edits[file] : readFileSync(join(root, file), "utf8");

    if (typeof text !== "string") throw new Error(`Expected a text edit for ${file}.`);

    const document = readDocument({ file, text }, format);
    const scripts = new Map<string, Script>();

    for (const script of document.scripts) {
      const path = add({ file, lang: script.lang, code: document.source(script) });
      scripts.set(path, script);
    }

    // Only literal references need TS resolution. Keep one statement per original site
    // so the compiler handles aliases, package conditions and imports independently.
    const references = document.references.filter((ref) => ref.literal);

    if (references.length) {
      const code = references
        .map((ref) => {
          const name = JSON.stringify(ref.literal?.value);

          return ref.kind === "import" ? `import ${name};` : `import(${name});`;
        })
        .join("\n");
      const links = add({ file, lang: "ts", code });

      components.set(file, { format, edited, document, scripts, references, links });
    } else components.set(file, { format, edited, document, scripts, references });
  }

  function modulePath({ resolvedFileName, extension }: ResolvedModule) {
    if (targets.size) {
      const path = resolve(resolvedFileName);
      const component = targets.get(path);

      // Cart.vue and an explicit Cart.d.vue.js can select the same path with
      // different extensions. Never expose a synthetic declaration to the user.
      if (component && extension.startsWith(".d.")) return component;

      if (virtual.has(path)) return null;
    }

    return project.getCanonicalPath(resolvedFileName);
  }

  return { components, virtual, originals, modulePath, formats };
}

export function componentPaths(file: string, component: Component | undefined) {
  if (!component) return [file];

  const paths = [...component.scripts.keys()];

  if (component.links) paths.push(component.links);

  return paths;
}

function order(a: { line: number; column: number }, b: { line: number; column: number }) {
  return a.line - b.line || a.column - b.column;
}

export function componentFacts(
  component: Component,
  input: (path: string) => ModuleInput,
): ModuleFacts {
  const { document, scripts, links, format, references } = component;
  const { file, point } = document;
  const dependencies: Dependency[] = [];
  const entries = [...scripts].map(([path, script]) => ({
    ...input(path),
    region: script.region,
    moduleExports: script.moduleExports,
  }));
  const parts = readScripts(entries, document.reads);
  // Instance props and client-only bindings do not belong to the module namespace.
  const exposed = parts.filter((_, index) => entries[index]?.moduleExports !== false);

  for (const part of parts) for (const edge of part.dependencies) dependencies.push(edge);

  if (links) {
    for (const edge of readDependencies(input(links))) {
      const ref = references[edge.line - 1];

      if (!ref?.literal) throw new Error(`Cannot locate a template import in ${file}.`);

      dependencies.push({
        ...edge,
        ...point(ref.start),
        region: ref.region,
        specifierAt: { file, ...point(ref.literal.start) },
      });
    }
  }

  const computed = parts.flatMap((part) => part.computed);

  for (const ref of document.references)
    if (!ref.literal) computed.push({ file, ...point(ref.start), kind: "import" });

  return {
    file,
    component: document.layout(format, component.edited),
    dependencies: dependencies.toSorted(order),
    comments: mergeComments([document.comments, ...parts.map((part) => part.comments)]),
    computed: computed.toSorted(order),
    directExports: exposed.flatMap((part) => part.directExports),
    signatures: parts.flatMap((part) => part.signatures),
    globals: parts.flatMap((part) => part.globals),
    objects: parts.flatMap((part) => part.objects),
    chains: exposed.flatMap((part) => part.chains),
    values: exposed.flatMap((part) => part.values),
    forwards: exposed.flatMap((part) => part.forwards),
    declarations: new Set(exposed.flatMap((part) => [...part.declarations])),
    aliases: exposed.flatMap((part) => part.aliases),
  };
}
