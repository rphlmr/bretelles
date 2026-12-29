import type { Dependency, Forward, Location, Phase, GraphInput } from "../model/contract.public.ts";
import type { Arc } from "./contract.ts";

interface Projection extends GraphInput {
  readonly sources: ReadonlyMap<string, { readonly owner: string | null }>;
  readonly followReexports: boolean;
  readonly grouped: boolean;
}
interface Request {
  readonly file: string;
  readonly name: string | null;
  readonly phase: Phase;
}

/** Only ambiguous selections need to consider every export reachable through unowned modules. */
function hasForeignOwner(input: Projection, { start, file }: { start: string; file: string }) {
  const reachable = new Set([file]);

  for (const current of reachable) {
    const owner = input.sources.get(current)?.owner;

    if (owner) {
      if (owner !== start) {
        return true;
      }

      continue;
    }

    for (const { dependency } of input.modules.get(current)?.forwards ?? []) {
      if (dependency.target) {
        reachable.add(dependency.target);
      }
    }
  }

  return false;
}

function follow(request: Request, forward: Forward): Request | null {
  const { dependency, exported, member } = forward;

  if (!dependency.target) {
    return null;
  }

  return {
    file: dependency.target,
    name: exported === null ? request.name : member.name,
    phase: [request.phase, dependency.phase, member.phase].includes("type") ? "type" : "runtime",
  };
}

/** Resolve just the requested name. Unrelated exports of a shared module must not create dependencies. */
export function projectOwners(input: Projection) {
  const { sources, selected, modules } = input;
  const arcs: Arc[] = [];
  const unknown: (Location & { via: string; relatedFile: string })[] = [];

  function project(start: string, dependency: Dependency) {
    const { file, line, column, target, phase } = dependency;

    if (!target) {
      return;
    }

    const direct = sources.get(target)?.owner;

    if (direct) {
      if (!input.grouped || direct !== start) {
        arcs.push({ start, end: direct, dependency, phase, origin: target });
      }

      return;
    }

    if (!input.followReexports) return;

    const ambiguous = new Map<string, string>();

    for (const selection of dependency.selections) {
      const seen = new Set<string>();
      const relays: string[] = [];
      let request: Request | null = { file: target, ...selection };
      let relatedFile = selected.has(file) ? file : undefined;

      while (request) {
        const via: string = request.file;
        const key = JSON.stringify([via, request.name, request.phase]);

        if (seen.has(key)) {
          break;
        }

        seen.add(key);
        const owner = sources.get(via)?.owner;

        if (owner) {
          if (owner !== start) {
            arcs.push({
              start,
              end: owner,
              dependency,
              phase: request.phase,
              origin: via,
              via: relays,
            });
          }

          break;
        }

        relays.push(via);

        if (selected.has(via)) relatedFile = via;

        const facts = modules.get(via);

        if (!facts || !facts.forwards.length) {
          break;
        }

        const name = request.name;

        if (name === null) {
          if (relatedFile && hasForeignOwner(input, { start, file: via })) {
            ambiguous.set(via, relatedFile);
          }

          break;
        }

        const explicit = facts.forwards.find((forward) => forward.exported === name);

        if (explicit) {
          if (explicit.member.name === null) {
            const destination = explicit.dependency.target;

            if (
              destination &&
              relatedFile &&
              hasForeignOwner(input, { start, file: destination })
            ) {
              ambiguous.set(via, relatedFile);
            }

            break;
          }

          request = follow(request, explicit);
          continue;
        }

        if (name === "default" || facts.declarations.has(name)) {
          break;
        }

        const stars = facts.forwards.filter((forward) => forward.exported === null);

        if (stars.length > 1) {
          if (relatedFile && hasForeignOwner(input, { start, file: via })) {
            ambiguous.set(via, relatedFile);
          }

          break;
        }

        request = stars[0] ? follow(request, stars[0]) : null;
      }
    }

    for (const [via, relatedFile] of ambiguous) {
      unknown.push({ file, line, column, via, relatedFile });
    }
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
