import type {
  Dependency,
  Forward,
  GraphInput,
  ModuleFacts,
  Phase,
} from "../model/contract.public.ts";
import type { AmbiguousForward, Arc } from "./contract.ts";

interface Projection extends GraphInput {
  readonly sources: ReadonlyMap<string, { readonly owner: string | null }>;
  readonly selectedOwners: ReadonlyMap<string, string>;
  readonly followReexports: boolean;
  readonly grouped: boolean;
}

interface Request {
  readonly file: string;
  readonly name: string | null;
  readonly phase: Phase;
  readonly ambiguousAt: string | undefined;
  readonly relatedFile: string | undefined;
}

function isRuntime({ member, dependency }: Forward) {
  return member.phase === "runtime" && dependency.phase === "runtime";
}

/** An explicit name wins. A type-only wildcard cannot compete with a runtime provider. */
function candidates(
  { forwards, declarations }: Pick<ModuleFacts, "forwards" | "declarations">,
  { name, phase }: Request,
) {
  if (name === null) return forwards;

  const explicit = forwards.find((forward) => forward.exported === name);

  if (explicit) return [explicit];

  if (name === "default" || declarations.has(name)) return [];

  const stars = forwards.filter((forward) => forward.exported === null);

  if (phase === "type") return stars;

  const values = stars.filter(isRuntime);

  return values.length ? values : stars;
}

/** Follow a single binding, keeping the linear path only up to the first ambiguity. */
function* providers({ sources, selected, modules }: Projection, first: Request) {
  const seen = new Set<string>();
  const relays: string[] = [];
  const pending = [first];

  for (const request of pending) {
    const { file, name, phase, ambiguousAt } = request;
    const relatedFile = request.relatedFile ?? (selected.has(file) ? file : undefined);
    // A loop may come back with a different phase or cross the requested scope.
    const key = JSON.stringify([file, name, phase, !!ambiguousAt, !!relatedFile]);

    if (seen.has(key)) continue;

    seen.add(key);
    const owner = sources.get(file)?.owner;

    if (owner) {
      yield { owner, origin: file, phase, relays, ambiguousAt, relatedFile };
      continue;
    }

    const facts = modules.get(file);

    if (!facts?.forwards.length) continue;

    if (!ambiguousAt) relays.push(file);

    const matches = candidates(facts, request);

    for (const forward of matches) {
      const destination = forward.dependency.target;

      if (!destination) continue;

      const namespace = forward.exported !== null && forward.member.name === null;
      const uncertain = name === null || matches.length > 1 || namespace;
      pending.push({
        file: destination,
        name: forward.exported === null ? name : forward.member.name,
        phase: phase === "runtime" && isRuntime(forward) ? "runtime" : "type",
        ambiguousAt: ambiguousAt ?? (uncertain ? file : undefined),
        relatedFile,
      });
    }
  }
}

/** Resolve just the requested name. Unrelated exports of a shared module must not create dependencies. */
export function projectOwners(input: Projection) {
  const { sources, selected, modules, selectedOwners } = input;
  const arcs: Arc[] = [];
  const unknown: AmbiguousForward[] = [];

  function project(start: string, dependency: Dependency) {
    const { file, line, column, target } = dependency;

    if (!target) return;

    const direct = sources.get(target)?.owner;

    if (direct) {
      if (!input.grouped || direct !== start)
        arcs.push({ start, end: direct, dependency, phase: dependency.phase, origin: target });

      return;
    }

    if (!input.followReexports) return;

    const ambiguous = new Map<string, AmbiguousForward>();

    for (const selection of dependency.selections) {
      const first = {
        file: target,
        ...selection,
        ambiguousAt: undefined,
        relatedFile: selected.has(file) ? file : undefined,
      };

      for (const provider of providers(input, first)) {
        const { owner, origin, phase, relays, ambiguousAt, relatedFile } = provider;

        if (owner === start) continue;

        if (!ambiguousAt) {
          arcs.push({ start, end: owner, dependency, phase, origin, via: relays });
          continue;
        }

        const related = relatedFile ?? selectedOwners.get(owner);
        const previous = ambiguous.get(ambiguousAt);

        if (!related || previous?.phase === "runtime" || previous?.phase === phase) continue;

        ambiguous.set(ambiguousAt, {
          file,
          line,
          column,
          via: ambiguousAt,
          relatedFile: related,
          phase,
        });
      }
    }

    for (const issue of ambiguous.values()) unknown.push(issue);
  }

  for (const [file, facts] of modules) {
    const owner = sources.get(file)?.owner;

    if (owner) {
      for (const dependency of facts.dependencies) {
        project(owner, dependency);
      }
    }
  }

  return { arcs, ambiguous: unknown };
}
