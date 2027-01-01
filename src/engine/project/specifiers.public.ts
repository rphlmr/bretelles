import { createFileSystem } from "typescript/fs";
import { API } from "typescript/sync";
import * as ts from "typescript/ast";
import type { Location } from "../model/contract.ts";
import { assertValid } from "./compiler.ts";
import { createImportReader } from "./imports.ts";

/** Inspect literal import sites in supplied text, including tests and declarations.
 * The virtual program never resolves dependencies or reads the caller's project. */
export function readImportSpecifiers(
  sources: Iterable<{ readonly file: string; readonly text: string }>,
) {
  const files = new Map<string, string>();
  const result: (Location & { specifier: string })[] = [];
  for (const { file, text } of sources) {
    if (
      !file ||
      file.includes("\\") ||
      file.split("/").some((part) => !part || part === "." || part === "..") ||
      files.has(`/${file}`)
    )
      throw new Error(`Expected a unique relative source path: ${file}`);
    files.set(`/${file}`, text);
  }
  if (!files.size) return result;
  using api = new API({ cwd: "/", runExternalCode: false });
  using snapshot = api.createSnapshot({
    fileSystem: createFileSystem([...files]),
    createPrograms: [
      {
        rootFiles: [...files.keys()],
        compilerOptions: { noResolve: true, noLib: true, types: [], allowJs: true, noEmit: true },
      },
    ],
  });
  const project = snapshot.getProjects()[0];
  if (!project) throw new Error("Cannot create the import inventory.");
  const program = snapshot.getProgram(project.id);
  if (!program) throw new Error("Cannot read the import inventory.");
  assertValid(program.getSyntacticDiagnostics());
  const checker = program.getProject().checker;
  for (const path of files.keys()) {
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`Missing source: ${path}`);
    const readImport = createImportReader(source, checker);
    const visit = (node: ts.Node) => {
      const site = readImport(node);
      if (site?.argument && ts.isStringLiteralLikeNode(site.argument)) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        result.push({
          file: path.slice(1),
          line: line + 1,
          column: character + 1,
          specifier: site.argument.text,
        });
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return result;
}
