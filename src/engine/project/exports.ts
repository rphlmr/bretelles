import * as ts from "typescript/ast";

import type { ExportBinding, Forward, ModuleFacts } from "../model/contract.ts";
import type { ExportsInput, Origin } from "./adapter.ts";
import { createOriginResolver, getNames, getPropertyKey, unwrap } from "./origins.ts";

type Resolver = ReturnType<typeof createOriginResolver>;

function getReexports({
  statement,
  edges,
  resolveOrigin,
}: {
  statement: ts.ExportDeclaration;
  edges: ExportsInput["edges"];
  resolveOrigin: Resolver["resolveOrigin"];
}): { forwards: Forward[]; locals: ExportBinding[]; direct: boolean } {
  const { exportClause, isTypeOnly } = statement;
  const dependency = edges.get(statement);
  const phase = isTypeOnly ? "type" : "runtime";

  if (!exportClause || ts.isNamespaceExport(exportClause)) {
    const exported = exportClause?.name.text ?? null;

    return {
      forwards: dependency ? [{ exported, dependency, member: { name: null, phase } }] : [],
      direct: false,
      locals: [],
    };
  }

  const forwards: Forward[] = [];
  const locals: ExportBinding[] = [];
  let direct = true;

  for (const specifier of exportClause.elements) {
    const local = specifier.propertyName ?? specifier.name;
    const edge = specifier.isTypeOnly ? (edges.get(exportClause) ?? dependency) : dependency;
    const binding: ReturnType<typeof resolveOrigin> = edge
      ? { dependency: edge, member: { name: local.text, phase }, directImport: true }
      : resolveOrigin(local, specifier.isTypeOnly ? "type" : phase);

    // Keep every edge for cycles, even if a single local item disqualifies this list.
    if (!binding?.directImport) {
      direct = false;
    }

    if (binding) {
      forwards.push({
        exported: specifier.name.text,
        dependency: binding.dependency,
        ...(binding.derived && { derived: true }),
        member: {
          name: binding.member.name,
          phase: isTypeOnly || specifier.isTypeOnly ? "type" : binding.member.phase,
        },
      });
    } else {
      locals.push({
        exported: specifier.name.text,
        member: { name: local.text, phase: specifier.isTypeOnly ? "type" : phase },
      });
    }
  }

  return { forwards, locals, direct };
}

function getAccess(node: ts.Expression) {
  if (ts.isPropertyAccessExpression(node)) {
    return { base: node.expression, key: node.name.text };
  }

  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLikeNode(node.argumentExpression)) {
    return { base: node.expression, key: node.argumentExpression.text };
  }

  return null;
}

function isModuleExports(node: ts.Expression) {
  const access = getAccess(node);

  return access?.key === "exports" && ts.isIdentifier(access.base) && access.base.text === "module";
}

function getCommonJsName(node: ts.Expression): string | null {
  if (isModuleExports(node)) {
    return "default";
  }

  const access = getAccess(node);

  if (!access) {
    return null;
  }

  const { base, key } = access;

  return (ts.isIdentifier(base) && base.text === "exports") || isModuleExports(base) ? key : null;
}

function isModuleConstant(declaration: ts.VariableDeclaration) {
  const list = declaration.parent;
  return (
    ts.isIdentifier(declaration.name) &&
    !!(list.flags & ts.NodeFlags.Const) &&
    ts.isVariableStatement(list.parent) &&
    ts.isSourceFile(list.parent.parent)
  );
}

function isAliasOrExport(name: ts.Identifier) {
  let node: ts.Expression = name;
  while (ts.isExpression(node.parent) && unwrap(node.parent) === name) node = node.parent;
  const { parent } = node;
  if (ts.isVariableDeclaration(parent)) {
    return parent.name === name || (parent.initializer === node && isModuleConstant(parent));
  }
  return (
    ts.isExportSpecifier(parent) ||
    ts.isExportAssignment(parent) ||
    ts.isTypeQueryNode(parent) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === name) ||
    (ts.isPropertyAssignment(parent) && parent.name === name)
  );
}

/** Once an object escapes or is written through any alias, its initial members aren't proof. */
function createObjectReader(
  { source, checker }: ExportsInput,
  constant: Resolver["resolveConstant"],
) {
  let escaped: Set<ts.Expression> | undefined;
  function findEscapes() {
    const uses: ts.Identifier[] = [];
    function visit(node: ts.Node) {
      if (
        ts.isIdentifier(node) &&
        !isAliasOrExport(node) &&
        ts.isObjectLiteralExpression(constant(node))
      ) {
        uses.push(node);
      }
      node.forEachChild(visit);
    }
    source.forEachChild(visit);

    // Ignore parameters, properties and nested bindings that share the object's name.
    const objects = new Set<ts.Expression>();
    const symbols = checker.getSymbolAtLocation(uses);
    for (const [index, use] of uses.entries()) {
      const symbol = ts.isShorthandPropertyAssignment(use.parent)
        ? checker.getShorthandAssignmentValueSymbol(use.parent)
        : symbols[index];
      if (
        !symbol ||
        symbol.declarations.some((item) => {
          const declaration = item.resolve();
          return (
            declaration && ts.isVariableDeclaration(declaration) && isModuleConstant(declaration)
          );
        })
      )
        objects.add(constant(use));
    }
    return objects;
  }

  return function objectLiteral(expression: ts.Expression) {
    const value = constant(expression);
    if (!ts.isObjectLiteralExpression(value)) return null;
    if (value === unwrap(expression)) return value;
    escaped ??= findEscapes();
    return escaped.has(value) ? null : value;
  };
}

/** Only explicit assignments and shorthand properties pass through a value unchanged. */
function getObjectMembers(
  value: ts.ObjectLiteralExpression,
  constant: Resolver["resolveConstant"],
) {
  const members = new Map<string, ts.Expression | null>();
  const spreads: ts.Expression[] = [];

  for (const property of value.properties) {
    if (ts.isSpreadAssignment(property)) {
      spreads.push(property.expression);
      continue;
    }

    const key = property.name ? getPropertyKey(property.name, constant) : null;

    if (key === null) {
      continue;
    }

    if (ts.isPropertyAssignment(property)) {
      members.set(key, property.initializer);
    } else if (ts.isShorthandPropertyAssignment(property) && ts.isIdentifier(property.name)) {
      members.set(key, property.name);
    } else {
      members.set(key, null);
    }
  }

  return { members, spreads };
}

/** Keep forwarding chains separate from locally defined symbols, which mask wildcard exports. */
export function readExports(input: ExportsInput) {
  const { source, locate, edges } = input;
  const { resolveOrigin, resolveConstant } = createOriginResolver(input);
  const getObjectLiteral = createObjectReader(input, resolveConstant);
  const declarations = new Set<string>();
  const forwards: Forward[] = [];
  const aliases: ModuleFacts["aliases"][number][] = [];
  // An ESM object property isn't a named module export. Don't add it to the owner-cycle graph.
  const properties: Origin[] = [];

  function recordProperties(value: ts.ObjectLiteralExpression) {
    const { members } = getObjectMembers(value, resolveConstant);
    for (const expression of members.values()) {
      const origin = expression && resolveOrigin(expression, "runtime");
      if (origin) properties.push(origin);
    }
  }

  function recordAssignment(
    statement: ts.Statement,
    assignment: { name: string; expression: ts.Expression },
  ) {
    const origin = resolveOrigin(assignment.expression, "runtime");
    declarations.add(assignment.name);

    if (origin) {
      const binding = { exported: assignment.name, ...origin };
      aliases.push({ ...locate(statement), kind: "value", bindings: [binding] });
      forwards.push(binding);
    }
  }

  function recordCommonJsObject(statement: ts.Statement, value: ts.ObjectLiteralExpression) {
    const { members, spreads } = getObjectMembers(value, resolveConstant);
    const before = forwards.length;
    declarations.add("default");

    for (const [exported, expression] of members) {
      const origin = expression && resolveOrigin(expression, "runtime");
      declarations.add(exported);

      if (origin) {
        forwards.push({ exported, ...origin });
      }
    }

    for (const spread of spreads) {
      const origin = resolveOrigin(spread, "runtime");

      if (origin) {
        forwards.push({ exported: null, ...origin });
      }
    }

    if (forwards.length !== before) {
      aliases.push({ ...locate(statement), kind: "value", bindings: forwards.slice(before) });
    }
  }

  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      const {
        forwards: exports,
        locals,
        direct,
      } = getReexports({ statement, edges, resolveOrigin });

      if (!clause || !ts.isNamedExports(clause) || clause.elements.length) {
        const site = locate(statement);
        aliases.push(
          direct
            ? { ...site, kind: "named", bindings: exports }
            : {
                ...site,
                kind: exports.length ? "value" : "list",
                bindings: [...exports, ...locals],
              },
        );
      }

      if (clause && ts.isNamedExports(clause)) {
        for (const specifier of clause.elements) {
          declarations.add(specifier.name.text);
          if (statement.moduleSpecifier || statement.isTypeOnly || specifier.isTypeOnly) continue;
          const local = specifier.propertyName ?? specifier.name;
          const object = ts.isIdentifier(local) && getObjectLiteral(local);
          if (object) recordProperties(object);
        }
      }

      forwards.push(...exports);
      continue;
    }

    if (ts.isExportAssignment(statement)) {
      const object = getObjectLiteral(statement.expression);

      if (object && statement.isExportEquals) {
        recordCommonJsObject(statement, object);
      } else {
        if (object) recordProperties(object);
        recordAssignment(statement, { name: "default", expression: statement.expression });
      }

      continue;
    }

    if (
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const { left, right } = statement.expression;
      const name = getCommonJsName(left);
      const object = isModuleExports(left) && getObjectLiteral(right);

      if (object) {
        recordCommonJsObject(statement, object);
      } else if (name) {
        recordAssignment(statement, { name, expression: right });
      }

      continue;
    }

    if (
      !statement.getModifiers()?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      const before = forwards.length;

      for (const item of statement.declarationList.declarations) {
        const object =
          item.initializer && ts.isIdentifier(item.name) && getObjectLiteral(item.initializer);
        if (object) recordProperties(object);

        for (const name of getNames(item.name)) {
          declarations.add(name.text);
          const origin =
            item.initializer &&
            resolveOrigin(ts.isIdentifier(item.name) ? item.initializer : name, "runtime");

          if (origin) {
            forwards.push({ exported: name.text, ...origin });
          }
        }
      }

      if (forwards.length !== before) {
        aliases.push({ ...locate(statement), kind: "value", bindings: forwards.slice(before) });
      }
    } else if (
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement)
    ) {
      if (statement.name) {
        declarations.add(statement.name.text);
      }

      if (ts.isImportEqualsDeclaration(statement)) {
        const dependency = edges.get(statement);
        if (dependency) {
          forwards.push({
            exported: statement.name.text,
            dependency,
            member: { name: null, phase: dependency.phase },
          });
        }
        aliases.push({ ...locate(statement), kind: "value" });
      }

      if (ts.isTypeAliasDeclaration(statement)) {
        const origin = resolveOrigin(statement.type, "type");

        if (origin) {
          const binding: Forward = {
            exported: statement.name.text,
            dependency: origin.dependency,
            member: { name: origin.member.name, phase: "type" },
          };
          forwards.push(binding);
          if (origin.typeUsage === "alias") {
            aliases.push({ ...locate(statement), kind: "type", bindings: [binding] });
          }
        }
      }
    }
  }

  return { declarations, forwards, aliases, properties };
}
