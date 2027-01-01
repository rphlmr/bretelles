interface Link {
  readonly start: string;
  readonly end: string;
}

function createIndex<Edge extends Link>(edges: readonly Edge[]) {
  const outgoing = new Map<string, Edge[]>();
  const incoming = new Map<string, string[]>();

  for (const edge of edges) {
    const next = outgoing.get(edge.start) ?? [];
    const previous = incoming.get(edge.end) ?? [];
    next.push(edge);
    previous.push(edge.start);
    outgoing.set(edge.start, next);
    incoming.set(edge.end, previous);
  }

  return { outgoing, incoming };
}

// Use explicit iterators so a generated chain cannot overflow the JS stack.
function getFinishOrder(graph: ReadonlyMap<string, readonly Link[]>) {
  const finished: string[] = [];
  const seen = new Set<string>();

  function open(vertex: string) {
    seen.add(vertex);

    return { vertex, edges: (graph.get(vertex) ?? []).values() };
  }

  for (const vertex of graph.keys()) {
    if (seen.has(vertex)) {
      continue;
    }

    const stack = [open(vertex)];

    while (stack.length) {
      const current = stack.at(-1);

      if (!current) {
        break;
      }

      const next = current.edges.next();

      if (next.done) {
        finished.push(current.vertex);
        stack.pop();
      } else if (!seen.has(next.value.end)) {
        stack.push(open(next.value.end));
      }
    }
  }

  return finished.toReversed();
}

/** Strongly connected components with at least one internal edge, including self-loops. */
export function findComponents<Edge extends Link>(edges: readonly Edge[]) {
  const { outgoing, incoming } = createIndex(edges);
  const assigned = new Set<string>();
  const components: { members: Set<string>; internal: Edge[] }[] = [];

  for (const seed of getFinishOrder(outgoing)) {
    if (assigned.has(seed)) {
      continue;
    }

    const members = new Set([seed]);
    assigned.add(seed);

    for (const vertex of members) {
      for (const previous of incoming.get(vertex) ?? []) {
        if (!assigned.has(previous)) {
          members.add(previous);
          assigned.add(previous);
        }
      }
    }

    const internal = [...members].flatMap(
      (key) => outgoing.get(key)?.filter((edge) => members.has(edge.end)) ?? [],
    );

    if (internal.length > 0) {
      components.push({ members, internal });
    }
  }

  return components;
}

/** Find a shortest path back from the chosen edge. Component order alone is not a path. */
export function closePath<Edge extends Link>(witness: Edge, internal: readonly Edge[]): Edge[] {
  const { outgoing } = createIndex(internal);
  const nextHop = new Map<string, Edge>();
  const frontier = new Set([witness.end]);

  for (const current of frontier) {
    if (current === witness.start) {
      break;
    }

    for (const destination of outgoing.get(current) ?? []) {
      if (!frontier.has(destination.end)) {
        nextHop.set(destination.end, destination);
        frontier.add(destination.end);
      }
    }
  }

  const reverse: Edge[] = [];
  let vertex = witness.start;

  while (vertex !== witness.end) {
    const previous = nextHop.get(vertex);

    if (previous === undefined) {
      throw new Error(`Missing return path from ${witness.end} to ${witness.start}.`);
    }

    reverse.push(previous);
    vertex = previous.start;
  }

  return [witness, ...reverse.toReversed()];
}
