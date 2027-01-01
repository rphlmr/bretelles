import { closePath, findComponents } from "../cycles/graph.public.ts";
import type { Dependency, EffectCycle, EffectStep, Location } from "../model/contract.ts";
import type { Effect, EffectGraph, ImportRule, StateWrite } from "./contract.ts";
import { isDeferred } from "./contract.ts";

type Link = { start: string; end: string; potential: boolean } & (
  | {
      trigger: EffectStep["trigger"];
      dependency?: string;
      effect: EffectStep["effect"];
      order: number;
    }
  | { write: StateWrite }
);

/** Separate vertices avoid multiplying every input by every setter of a large effect. */
function connect(effects: readonly Effect[], rejected: ReadonlyMap<Dependency, ImportRule>) {
  const links: Link[] = [];
  const allowed = effects.filter(({ origin, member }) => {
    const rule = rejected.get(origin);
    return !rule || rule.phase === "type" || (rule.members && !rule.members.includes(member));
  });
  const writers = new Map<string, number>();
  for (const { written } of allowed) {
    for (const state of written) writers.set(state, (writers.get(state) ?? 0) + 1);
  }

  for (const { site, inputs, fresh, everyRender, writes } of allowed) {
    // Keep setB(a + 1) tied to a even when b is also in the dependency list.
    for (const [input, group] of Map.groupBy(writes, (write) => write.input)) {
      const vertex = `#${links.length}`;
      const dependencies = input ? (inputs.has(input) ? [input] : []) : inputs;
      for (const state of dependencies) {
        links.push({
          start: state,
          end: vertex,
          potential: false,
          trigger: "dependency",
          effect: site,
          order: links.length,
        });
      }
      if (everyRender || fresh) {
        // A replacement computed from another state only changes when that operand changes.
        const causes = input ? [input] : new Set(group.map((write) => write.nextState));
        for (const state of causes) {
          if (inputs.has(state)) continue;
          links.push({
            start: state,
            end: vertex,
            potential: !!fresh,
            effect: site,
            order: links.length,
            trigger: fresh ? "fresh-dependency" : "every-render",
            ...(fresh && { dependency: fresh }),
          });
        }
      }
      for (const write of group) {
        const { nextState, via, update } = write;
        const deferred = via.some(isDeferred);
        const competing = !deferred && (writers.get(nextState) ?? 0) > 1;
        links.push({
          start: vertex,
          end: nextState,
          write: competing ? { ...write, update: { ...update, competing: true } } : write,
          potential: update.change === "copy" || deferred || competing,
        });
      }
    }
  }
  return links;
}

/** Positions, compiler symbols and wording must not determine a baseline or review identity. */
export function effectSubject({ component, cycle }: Pick<EffectCycle, "component" | "cycle">) {
  return [
    component,
    cycle.map(({ state, trigger, dependency, effect, via, update, nextState }) => [
      state,
      trigger,
      dependency,
      effect.hook,
      via.map(({ name }) => name),
      update.setter,
      ...(update.reducer ? ["reducer"] : []),
      update.change,
      nextState,
    ]),
  ];
}

function advice(cycle: readonly EffectStep[]) {
  const competing = cycle.find(({ update }) => update.competing);
  if (competing)
    return `Multiple effects write ${competing.nextState}. Check whether batched updates cancel or keep triggering each other.`;
  const unstable = cycle.find((step) => step.trigger === "fresh-dependency");
  if (unstable)
    return `Check whether ${unstable.dependency} gets a new identity on each render. Build it inside the effect from stable inputs when possible.`;
  if (cycle.some(({ via }) => via.some(isDeferred))) {
    return "A response can change the input that starts the work again. Separate request inputs from results and check when updates should stop.";
  }
  if (cycle.some((step) => step.trigger === "every-render")) {
    return "This effect runs after every commit. Derive the value during render or tie the update to the event that changes it.";
  }
  if (cycle.every(({ update }) => update.change === "copy")) {
    return "Copies can settle when values agree or alternate when they differ. Prefer a single source of truth.";
  }
  if (mayCancel(cycle)) {
    return "These changes can cancel or alternate depending on initial state. Prefer a single source of truth.";
  }
  return "These updates can trigger the effect again. Derive values during render or guard writes so they converge.";
}

/** A closed chain of inverse transformations can already be at a fixed point. */
function mayCancel(cycle: readonly EffectStep[]) {
  if (cycle.length === 1) return false;
  const changes = new Set(cycle.map((step) => step.update.change));
  return (
    !changes.has("fresh") &&
    (changes.has("toggle") || (changes.has("increment") && changes.has("decrement")))
  );
}

function at({ file, line, column }: Location) {
  return `${file}:${line}:${column}`;
}

export function formatEffectPath({ cycle }: EffectCycle) {
  const path = [cycle[0]?.state];
  for (const { trigger, dependency, effect, via, update, nextState } of cycle) {
    if (trigger === "every-render") path.push("every commit");
    if (trigger === "fresh-dependency") path.push(`new ${dependency} on render`);
    path.push(`${effect.hook} at ${at(effect)}`);
    for (const call of via) path.push(`${call.name} at ${at(call)}`);
    path.push(`${update.setter} at ${at(update)}`);
    if (update.reducer) path.push(`reducer at ${at(update.reducer)}`);
    path.push(nextState);
  }
  return path.join(" → ");
}

function describe(component: string, links: readonly Link[]) {
  // Prefer a self-update, otherwise close the first effect in source order by breadth-first search.
  const writes = new Set(
    links.filter((link) => "write" in link).map(({ start, end }) => start + end),
  );
  let first: Extract<Link, { trigger: string }> | undefined;
  let direct = false;
  for (const link of links) {
    if ("write" in link) continue;
    const self = writes.has(link.end + link.start);
    if (!first || (self && !direct) || (self === direct && link.order < first.order)) {
      first = link;
      direct = self;
    }
  }
  if (!first) throw new Error("Missing feedback trigger.");
  const path = closePath<Link>(first, links);
  const cycle: EffectStep[] = [];
  for (let i = 0; i < path.length; i += 2) {
    const read = path[i];
    const update = path[i + 1];
    if (!read || !("trigger" in read) || !update || !("write" in update))
      throw new Error("Invalid feedback path.");
    const { start: state, trigger, dependency, effect } = read;
    const { via, update: setter, nextState } = update.write;
    cycle.push({
      state,
      trigger,
      ...(dependency && { dependency }),
      effect,
      via,
      update: setter,
      nextState,
    });
  }
  const { file, line, column } = first.effect;
  const potential = path.some((link) => link.potential) || mayCancel(cycle);
  const title = potential ? "Potential feedback cycle" : "State feedback cycle";
  const finding: EffectCycle = {
    file,
    line,
    column,
    code: "effect_cycle",
    ruleId: "react/effect-cycle",
    component,
    cycle,
    message: `${title} in ${component}. ${advice(cycle)}`,
  };
  return potential
    ? { ...finding, confidence: "potential" as const }
    : { ...finding, confidence: "high" as const };
}

/** A tentative shortcut must never obscure a blocking cycle. Report one witness per group. */
export function* checkEffectCycles(
  graphs: readonly EffectGraph[],
  rejected: ReadonlyMap<Dependency, ImportRule>,
) {
  for (const { component, effects } of graphs) {
    const allowed = connect(effects, rejected);
    const certain = allowed.filter((link) => !link.potential);
    const reported = new Set<string>();
    for (const { internal, members } of findComponents(certain)) {
      yield describe(component, internal);
      for (const member of members) reported.add(member);
    }
    if (allowed.length === certain.length) continue;
    const remaining = allowed.filter(
      (link) => !reported.has(link.start) && !reported.has(link.end),
    );
    for (const { internal } of findComponents(remaining)) yield describe(component, internal);
  }
}
