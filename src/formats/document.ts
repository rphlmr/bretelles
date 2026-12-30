import type { Comment } from "../engine/model/contract.public.ts";
import type { ComponentRegion, ComponentLayout } from "./positions.public.ts";
import { componentText, positions, type Span } from "./positions.public.ts";

export interface Script extends Span {
  readonly region: ComponentRegion;
  readonly lang: string;
  readonly ordinal?: number;
  readonly moduleExports?: boolean;
}

export interface Reference {
  readonly region: ComponentRegion;
  readonly kind: "import" | "dynamic";
  readonly start: number;
  readonly literal?: { readonly start: number; readonly value: string } | undefined;
}

export interface DocumentInput {
  readonly file: string;
  readonly text: string;
}

export function createDocument({ file, text: rawText }: DocumentInput) {
  const text = componentText(rawText);
  const { point } = positions(text);
  const comments = new Map<number, Comment>();
  const references = new Map<number, Reference>();
  const scripts: Script[] = [];
  const inactive: (Span & { ordinal: number })[] = [];
  const reads = new Map<string, Set<string | null>>();
  const conflicts = new Map<string, string>();

  function read(name: string, member: string | null) {
    const members = reads.get(name) ?? new Set<string | null>();
    members.add(member);
    reads.set(name, members);
  }

  function addScript(input: Script) {
    const { start, end, lang } = input;

    if (!["js", "ts", "jsx", "tsx"].includes(lang))
      throw new Error(`Unsupported script language "${lang}".`);

    if (start > end || end > text.length || start < 0)
      throw new Error("Cannot locate an embedded script.");

    scripts.push(input);
  }

  function comment({ start, end }: Span) {
    const raw = text.slice(start, end);
    const html = raw.startsWith("<!--");
    const line = raw.startsWith("//");

    if (!html && !line && !raw.startsWith("/*"))
      throw new Error(`Cannot locate a comment at offset ${start}.`);

    const body = html ? raw.slice(4, -3) : line ? raw.slice(2) : raw.slice(2, -2);

    // HTML processors recognize toggles, not JS config objects or global declarations.
    if (html && !/^\s*(?:eslint|oxlint)-(?:disable|enable)/.test(body)) return;

    comments.set(start, { file, ...point(start), kind: line ? "line" : "block", text: body });
  }

  function reference(value: Reference) {
    references.set(value.start, value);
  }

  function result(resolveTags: ResolveTags | void) {
    const ordered = scripts.toSorted((a, b) => a.start - b.start);
    const bounds = ({ start, end }: Span) => ({ start, end, from: point(start), to: point(end) });

    return {
      file,
      text,
      point,
      reads,
      conflicts,
      resolveTags,
      layout(format: ComponentLayout["format"], edited = false): ComponentLayout {
        return {
          format,
          ...(edited && { buffer: rawText }),
          ...(inactive.length && {
            inactive: inactive.map((slot) => ({ ...bounds(slot), ordinal: slot.ordinal })),
          }),
          scripts: ordered.map((script) => ({
            ...bounds(script),
            region: script.region,
            ...(script.ordinal !== undefined && { ordinal: script.ordinal }),
          })),
        };
      },
      source(script: Script) {
        const { line, column } = point(script.start);

        return (
          "\n".repeat(line - 1) + " ".repeat(column - 1) + text.slice(script.start, script.end)
        );
      },
      scripts: ordered,
      comments: [...comments.values()],
      references: [...references.values()].toSorted((a, b) => a.start - b.start),
    };
  }

  return {
    file,
    text,
    script: addScript,
    inactive,
    comment,
    reference,
    read,
    conflicts,
    result,
  };
}

export type Document = ReturnType<typeof createDocument>;
// Tag resolution needs the runtime bindings of the owning TypeScript program.
export type ResolveTags = (lookup: (name: string) => "namespace" | "value" | undefined) => void;
export type Reader = (document: Document) => ResolveTags | void;
