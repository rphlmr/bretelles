import { closePath, findComponents } from "./graph.public.ts";
import type { Arc, Loop } from "./contract.ts";

function componentKey(members: ReadonlySet<string>) {
  return JSON.stringify([...members].toSorted());
}

/** Retain all cyclic edges even when one runtime witness explains a mixed component. */
export function findCycles(edges: readonly Arc[]) {
  const hasTypes = edges.some((edge) => edge.phase === "type");
  const live = findComponents(hasTypes ? edges.filter((edge) => edge.phase === "runtime") : edges);
  const components = hasTypes ? findComponents(edges) : live;
  const loops: Loop[] = live.map((component) => ({ ...component, phase: "runtime" }));

  if (hasTypes) {
    const runtimeGroups = new Set(live.map((component) => componentKey(component.members)));

    for (const component of components) {
      if (!runtimeGroups.has(componentKey(component.members))) {
        loops.push({ ...component, phase: "type" });
      }
    }
  }

  return { loops, components };
}

export function closeLoop(witness: Arc, internal: readonly Arc[]): string[] {
  return [witness.start, ...closePath(witness, internal).map((edge) => edge.end)];
}
