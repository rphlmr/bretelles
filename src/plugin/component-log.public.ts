import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod";

// The host and the SDK can run in different processes and load separate copies
// of the package. Only serialize the evidence needed to check the native report.
const Site = z.object({ file: z.string(), rule: z.string() });
const Point = Site.extend({ line: z.int().positive(), column: z.int().positive() });
const Visit = Site.extend({
  kind: z.literal("visit"),
  block: z.union([z.literal("document"), z.int().nonnegative()]),
});
const Reporter = Site.extend({ kind: z.literal("reporter"), reporter: z.string() });
const Origin = Point.extend({ kind: z.literal("origin"), id: z.uuid() });
const Report = Point.extend({
  kind: z.literal("report"),
  message: z.string(),
  reporter: z.string().optional(),
  astroClientBOM: z.literal(true).optional(),
});
const Event = z.discriminatedUnion("kind", [Visit, Reporter, Origin, Report]);

export type Registration = z.output<typeof Reporter>;
export type Emitted = z.output<typeof Report>;
export type Origin = z.output<typeof Origin>;
type Block = z.output<typeof Visit>["block"];

export function recordComponent(entry: z.output<typeof Event>) {
  const trace = process.env.BRETELLES_COMPONENT_VISITS;

  if (trace) appendFileSync(trace, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

function readLog(path: string, canonical: (rule: string) => string) {
  const visits = new Map<string, Map<string, Set<Block>>>();
  const reports: Emitted[] = [];
  const origins = new Map<string, Origin>();
  const registrations: Registration[] = [];

  if (existsSync(path))
    for (const entry of readFileSync(path, "utf8").trimEnd().split("\n")) {
      const event = Event.parse(JSON.parse(entry));

      switch (event.kind) {
        case "reporter":
          registrations.push(event);
          break;
        case "report":
          reports.push(event);
          break;
        case "origin":
          origins.set(event.id, event);
          break;
        case "visit": {
          const key = canonical(event.rule);
          const rules = visits.get(event.file) ?? new Map<string, Set<Block>>();
          const blocks = rules.get(key) ?? new Set<Block>();
          blocks.add(event.block);
          rules.set(key, blocks);
          visits.set(event.file, rules);
          break;
        }
      }
    }

  return { visits, reports, origins, registrations };
}

export const clearedComponentEnv = {
  BRETELLES_COMPONENT_VISITS: undefined,
  BRETELLES_COMPONENT_REPORTS: undefined,
  BRETELLES_ESLINT_REPORTERS: undefined,
};

// Usually the shared project owns the temporary directory. A syntax-only
// Astro rule needs the virtual paths without ever opening a TS project.
export function componentLog({
  path,
  reporters,
  eslint,
  strict,
}: {
  path: string | undefined;
  reporters: boolean;
  eslint: boolean;
  strict: boolean;
}) {
  if (!path && !reporters) return;

  const local = path ? undefined : mkdtempDisposableSync(join(tmpdir(), "bretelles-"));
  const file = local ? join(local.path, "visits.jsonl") : path;
  const token = eslint ? undefined : randomUUID();

  return {
    token,
    env: {
      BRETELLES_COMPONENT_VISITS: file,
      BRETELLES_ESLINT_REPORTERS: reporters ? "1" : undefined,
      BRETELLES_COMPONENT_REPORTS: token ?? (strict ? "verify" : undefined),
    },
    read(canonical: (rule: string) => string) {
      if (!file) throw new Error("Missing component log.");

      return readLog(file, canonical);
    },
    [Symbol.dispose]() {
      local?.remove();
    },
  };
}
