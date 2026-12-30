type Point = { readonly line: number; readonly column: number };

// Use the same coordinates as TypeScript and ESLint, with a leading BOM removed.
export function componentText(text: string) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Convert compiler offsets and native coordinates without normalizing newlines or Unicode. */
export function positions(text: string) {
  const starts = [0];

  for (const match of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g))
    starts.push(match.index + match[0].length);

  function point(offset: number) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length)
      throw new RangeError(`Invalid component offset ${offset}.`);

    let low = 0;
    let high = starts.length;

    while (low + 1 < high) {
      const middle = (low + high) >>> 1;

      if ((starts[middle] ?? 0) <= offset) low = middle;
      else high = middle;
    }

    return { line: low + 1, column: offset - (starts[low] ?? 0) + 1 };
  }

  function offsetAt({ line, column }: Point) {
    const start = starts[line - 1];

    if (
      start === undefined ||
      column < 1 ||
      start + column - 1 >= (starts[line] ?? text.length + 1)
    )
      throw new RangeError(`Invalid component location ${line}:${column}.`);

    return start + column - 1;
  }

  return { point, offset: offsetAt };
}

export interface Span {
  readonly start: number;
  readonly end: number;
}

export function containsOffset(span: Span, offset: number) {
  return offset >= span.start && offset < span.end;
}

/** Physical script boundaries shared by the graph and native processors. */
export interface ComponentLayout {
  readonly format: ComponentRegion["format"];
  /** Supplied only for unsaved editor buffers. */
  readonly buffer?: string;
  /** Data or external script slots still handed to an Astro processor. */
  readonly inactive?: readonly (Span & { ordinal: number; from: Point; to: Point })[];
  readonly scripts: readonly (Span & {
    readonly region: ComponentRegion;
    readonly ordinal?: number;
    readonly from: Point;
    readonly to: Point;
  })[];
}

/** Origin of a dependency in the physical document. A template is distinct from its scripts. */
export type ComponentRegion =
  | { readonly format: "vue"; readonly role: "normal" | "setup" | "template" }
  | { readonly format: "svelte"; readonly role: "module" | "instance" | "template" }
  | { readonly format: "astro"; readonly role: "server" | "client" | "template" };
