import * as ts from "typescript/ast";
import type { API, Checker } from "typescript/sync";

function isShorthandName(id: ts.Identifier) {
  // In ({ key = fallback } = input), only key has a separate property symbol.
  return ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id;
}

/** Resolve values in input order, including unresolved slots and shadowed names. */
export function createValueLookup(api: API, checker: Checker) {
  return function valueSymbols(ids: readonly ts.Identifier[]) {
    if (!ids.some(isShorthandName)) return checker.getSymbolAtLocation(ids);

    const direct: ts.Identifier[] = [];
    const names: ts.Identifier[] = [];

    for (const id of ids) {
      if (isShorthandName(id)) names.push(id);
      else direct.push(id);
    }

    const symbols = direct.length ? checker.getSymbolAtLocation(direct) : [];
    // The shorthand API takes one node per query. Bound the variadic call for generated files.
    const batchSize = 256;

    for (let start = 0; start < names.length; start += batchSize) {
      const batch = names.slice(start, start + batchSize);
      symbols.push(
        ...api.batch(
          ...batch.map((id) => checker.getShorthandAssignmentValueSymbol.gen(id.parent)),
        ),
      );
    }

    let ordinary = 0;
    let shorthand = direct.length;

    return ids.map((id) => symbols[isShorthandName(id) ? shorthand++ : ordinary++]);
  };
}

export type ValueLookup = ReturnType<typeof createValueLookup>;
