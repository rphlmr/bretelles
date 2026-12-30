import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathIn } from "../definitions/selection.public.ts";
import { recordComponent } from "./component-log.public.ts";
import type { Location } from "../engine/model/contract.public.ts";
import { localTarget } from "../engine/model/contract.public.ts";
import { isSource } from "../engine/ownership/contract.public.ts";
import type { ComponentLayout } from "../formats/positions.public.ts";
import { componentText, containsOffset, positions } from "../formats/positions.public.ts";
import type { NativeContext, PluginFile, Position } from "./contract.ts";

const documents = new WeakMap<ComponentLayout, ReturnType<typeof physical>>();
// The app and a shared rule package may each have their own physical SDK copy.
// The visitor belongs to this input, even when its factory came from the other copy.
const visitKey = Symbol.for("bretelles.componentVisit.v1");
type ComponentFile = PluginFile & { readonly [visitKey]?: () => Visit | undefined };

function physical(source: string) {
  const text = componentText(source);
  return { text, bom: text !== source, ...positions(text) };
}

interface Visit {
  readonly block: number | "document" | "empty";
  readonly astroClientBOM?: boolean;
  readonly fileStart: boolean;
  readonly local: (at: Location) => Position | undefined;
  readonly physical: (start: Position) => Position;
  imports?: true;
}
const empty: Visit = {
  block: "empty",
  fileStart: false,
  local: () => undefined,
  physical: (start) => start,
};

function lines(text: string) {
  const rows = text.split(/\r\n|[\n\r\u2028\u2029]/);
  const first = rows.findIndex((line) => line.trim());
  const last = rows.findLastIndex((line) => line.trim());

  return { first, body: rows.slice(first, last + 1) };
}

// Native partial parsers trim different amounts of surrounding whitespace.
// Astro's ESLint processor also dedents each line and can inject define:vars.
function fragment({
  layout,
  original,
  context,
}: {
  layout: ComponentLayout;
  original: ReturnType<typeof physical>;
  context: NativeContext;
}) {
  const text = context.sourceCode.text ?? "";
  const virtual = !!context.physicalFilename && context.filename !== context.physicalFilename;
  const astro = layout.format === "astro" && virtual;
  const header = astro
    ? (/^\/\* global\r?\n(?:[^\r\n]*\r?\n)*?-- define:vars \*\/\r?\n/.exec(text)?.[0] ?? "")
    : "";
  const native = lines(text.slice(header.length));
  // The official Astro processor numbers both executable scripts and some
  // data slots. Compare the ordinal before accepting even a unique text match.
  const ordinal = astro ? Number(/[/\\](\d+)_\d+\.[jt]s$/.exec(context.filename)?.[1]) : undefined;
  const matches = (source: ReturnType<typeof lines>) =>
    source.body.length === native.body.length &&
    source.body.every((line, i) => line.trim() === native.body[i]?.trim());
  const inactive = ordinal && layout.inactive?.find((slot) => slot.ordinal === ordinal);

  if (inactive && matches(lines(original.text.slice(inactive.start, inactive.end)))) return empty;

  const leading = header.split("\n").length - 1 + native.first;
  const candidates = [];

  for (const [block, script] of layout.scripts.entries()) {
    if (astro && script.region.role !== "client") continue;

    if (ordinal && script.ordinal !== ordinal) continue;

    const source = lines(original.text.slice(script.start, script.end));

    if (!matches(source)) continue;

    const start = original.point(script.start);
    const delta = start.line - 1 + source.first - leading;
    const columns = source.body.map((line, i) => {
      const local = native.body[i] ?? "";

      return (
        (i + source.first === 0 ? start.column - 1 : 0) +
        line.length -
        line.trimStart().length -
        (local.length - local.trimStart().length)
      );
    });
    candidates.push({
      script,
      block,
      delta,
      columns,
      exact: text === original.text.slice(script.start, script.end),
    });
  }

  const exact = candidates.filter((candidate) => candidate.exact);
  const match = candidates.length === 1 ? candidates[0] : exact.length === 1 ? exact[0] : undefined;

  if (!match)
    throw new Error(
      `Cannot uniquely map this processor's script to ${context.physicalFilename ?? context.filename}.`,
    );

  const { block, delta, columns, script } = match;
  const column = (line: number) => columns[line - 1 - leading] ?? 0;

  return {
    block,
    astroClientBOM: !!ordinal && original.bom && script.ordinal === ordinal,
    fileStart:
      !virtual &&
      block ===
        layout.scripts.findIndex(({ start, end }) => original.text.slice(start, end).trim()),
    local(at: Location) {
      if (!containsOffset(script, original.offset(at))) return;

      const line = at.line - delta;

      return { line, column: at.column - 1 - column(line) };
    },
    physical(start: Position) {
      return { line: start.line + delta, column: start.column + column(start.line) };
    },
  };
}

function createVisit(context: NativeContext, input: PluginFile): Visit | undefined {
  const layout = input.project.modules.get(input.file)?.component;

  if (!layout) return;

  const original =
    documents.get(layout) ??
    physical(layout.buffer ?? readFileSync(join(context.cwd, input.file), "utf8"));
  documents.set(layout, original);
  const text = context.sourceCode.text;

  if (text === undefined) throw new Error(`Missing processor text for ${input.file}.`);

  if (componentText(text) !== original.text) {
    if (!text.trim()) return empty;

    return fragment({ layout, original, context });
  }

  return {
    block: "document",
    fileStart: true,
    local(at) {
      // Client scripts have their own virtual visit with independent overrides.
      if (
        layout.format === "astro" &&
        layout.scripts.some(
          (s) => s.region.role === "client" && containsOffset(s, original.offset(at)),
        )
      )
        return;

      return { line: at.line, column: at.column - 1 };
    },
    physical: (start) => start,
  };
}

// Keep a syntax-only plugin lazy, even in a checkout with indexed helpers.
export function bindComponent(context: NativeContext, input: PluginFile) {
  if (isSource(input.file)) return;

  let current: Visit | null | undefined;
  Object.defineProperty(input, visitKey, {
    value: () => {
      if (current === undefined) current = createVisit(context, input) ?? null;

      return current ?? undefined;
    },
  });
}

export function componentVisit(input: ComponentFile) {
  return input[visitKey]?.();
}

export function importVisit(context: NativeContext, input: ComponentFile) {
  if (!input[visitKey]) return;

  const { file, project } = input;
  const module = project.modules.get(file);

  if (
    !module?.component ||
    !module.dependencies.some((edge) => {
      if (project.selected.has(file)) return true;

      const target = localTarget(project, edge);

      return !!target && project.selected.has(target);
    })
  )
    return;

  const visit = componentVisit(input);
  const trace = process.env.BRETELLES_COMPONENT_VISITS;

  if (visit && trace && context.id && visit.block !== "empty") {
    recordComponent({ kind: "visit", file, rule: context.id, block: visit.block });
    visit.imports = true;
  }
}

// ESLint owns the final mapping and we verify it. Oxlint reports byte offsets
// in the fragment, so correlate each returned message with its physical origin.
export function componentMessage({
  visit,
  context,
  at,
  message,
}: {
  visit: Visit;
  context: NativeContext;
  at: Location;
  message: string;
}) {
  const trace = process.env.BRETELLES_COMPONENT_VISITS;
  const mode = process.env.BRETELLES_COMPONENT_REPORTS;

  if (!trace || !mode || !context.id) return message;

  const { file, line, column } = at;
  const origin = { file, line, column, rule: context.id };

  if (mode === "verify") {
    if (visit.imports)
      recordComponent({
        kind: "report",
        ...origin,
        message,
        ...(context.physicalFilename &&
          context.filename !== context.physicalFilename && {
            reporter: pathIn(context.cwd, context.filename),
          }),
        ...(line === 1 && visit.astroClientBOM && { astroClientBOM: true }),
      });

    return message;
  }

  const id = randomUUID();
  recordComponent({ kind: "origin", ...origin, id });

  return mode + id + message;
}
