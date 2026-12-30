import * as ts from "typescript/ast";
import type { DirectExport, Location } from "../model/contract.public.ts";
import type { ValueLookup } from "./symbols.ts";

function exportedNames(source: ts.SourceFile) {
  const names = new Map<string, ts.Identifier>();

  for (const statement of source.statements) {
    const modifiers = statement.getModifiers();

    if (!modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;

    if (
      modifiers.some(
        (m) => m.kind === ts.SyntaxKind.DefaultKeyword || m.kind === ts.SyntaxKind.DeclareKeyword,
      )
    )
      continue;

    if (ts.isVariableStatement(statement)) {
      for (const item of statement.declarationList.declarations) {
        if (item.initializer && ts.isIdentifier(item.name)) names.set(item.name.text, item.name);
      }
    } else if (
      ((ts.isFunctionDeclaration(statement) && statement.body) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name
    ) {
      names.set(statement.name.text, statement.name);
    }
  }

  return names;
}

/** Keep an exported implementation when its own module also uses the binding. */
export function createLocalUseReader({
  source,
  valueSymbols,
  locate,
  componentReads,
}: {
  source: ts.SourceFile;
  valueSymbols: ValueLookup;
  locate: (node: ts.Node) => Location;
  componentReads?: ((name: string) => ReadonlySet<string | null> | undefined) | undefined;
}) {
  const names = exportedNames(source);
  const uses: ts.Identifier[] = [];
  function visit(node: ts.Node) {
    if (!names.size || !ts.isIdentifier(node)) return;

    const declaration = names.get(node.text);

    if (declaration && declaration !== node) uses.push(node);
  }
  function finish(): DirectExport[] {
    const local = new Set<string>();

    if (uses.length) {
      // Check symbol identity. A parameter can shadow an export of the same name.
      const ids = [...names.values()];
      const symbols = valueSymbols([...ids, ...uses]);
      const declarations = new Map(ids.map((id, i) => [id.text, symbols[i]?.id]));

      for (const [i, use] of uses.entries()) {
        const symbol = symbols[ids.length + i];

        if (!symbol || symbol.id === declarations.get(use.text)) local.add(use.text);
      }
    }

    return [...names].map(([name, node]) => ({
      ...locate(node),
      name,
      usedLocally: local.has(name) || !!componentReads?.(name)?.size,
    }));
  }

  return { visit, finish };
}
