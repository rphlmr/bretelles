import { dirname, join, relative, sep } from "node:path";
import * as ts from "typescript/ast";
import { createFileSystem } from "typescript/fs";
import { JsxEmit, ModuleKind, ModuleResolutionKind, ScriptTarget } from "typescript/sync";

import { openCompiler } from "./compiler.ts";
import { assertValid } from "./tsconfig.ts";

function references(source: ts.SourceFile) {
  const names = new Set(source.typeReferenceDirectives.map((ref) => ref.fileName));

  for (const { fileName } of source.referencedFiles) {
    names.add(fileName.startsWith(".") ? fileName : `./${fileName}`);
  }

  for (const literal of [...source.imports, ...source.moduleAugmentations]) {
    if (ts.isStringLiteralLikeNode(literal)) {
      names.add(literal.text);
    }
  }

  return names;
}

/** Emit without writing to the checkout. Resolve local edges against the emitted files alone. */
export function readDeclarations({
  root,
  entries,
  tsconfig,
}: {
  root: string;
  entries: readonly string[];
  tsconfig: string | undefined;
}) {
  using api = openCompiler({ cwd: root, runExternalCode: false });
  const settings = tsconfig ? api.parseConfigFile(tsconfig) : undefined;

  if (settings) assertValid(settings.errors.filter((error) => error.code !== 18003));

  const options = {
    ...(settings?.options ?? {
      target: ScriptTarget.ES2024,
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      noUncheckedSideEffectImports: true,
      allowImportingTsExtensions: true,
      allowJs: true,
      checkJs: true,
      skipLibCheck: true,
      moduleResolution: ModuleResolutionKind.Bundler,
      module: ModuleKind.Preserve,
      jsx: JsxEmit.Preserve,
      types: [],
    }),
    rootDir: root,
    outDir: join(root, ".declarations"),
    declarationDir: join(root, ".declarations"),
    declaration: true,
    noEmit: false,
    emitDeclarationOnly: true,
    incremental: false,
    composite: false,
    declarationMap: false,
    sourceMap: false,
    inlineSourceMap: false,
    tsBuildInfoFile: undefined,
  };
  using program = api.createProgram(
    [...new Set([...(settings?.fileNames ?? []), ...entries.map((file) => join(root, file))])],
    options,
  );
  assertValid(program.getProgramDiagnostics());
  assertValid(program.getSyntacticDiagnostics());
  assertValid(program.getGlobalDiagnostics());
  // An unresolved dependency can otherwise erase an inferred public return type to any.
  assertValid(program.getSemanticDiagnostics());

  const output = program.emitToString();
  assertValid(output.diagnostics);

  if (output.emitSkipped || !output.outputFiles.size) {
    throw new Error("TypeScript emitted no declarations for the selected entries.");
  }

  const paths = new Map<string, string>();
  const files = Array.from(output.outputFiles, ([path, { text, sourceFileName }]) => {
    if (!sourceFileName) {
      throw new Error(`Cannot identify the source of ${path}.`);
    }

    const file = relative(root, sourceFileName).split(sep).join("/");
    paths.set(path, file);

    return { path, file, text };
  });

  // A full virtual filesystem prevents an unshipped source or installed package from completing a path.
  using snapshot = api.createSnapshot({
    fileSystem: createFileSystem(files.map(({ path, text }) => [path, text])),
  });
  using resolver = api.createModuleResolver(options);
  const graph = new Map<string, Map<string, string | undefined>>();

  for (const { path, file, text } of files) {
    using source = api.createSourceFile(path, text);
    const edges = new Map<string, string | undefined>();

    for (const name of references(source.sourceFile)) {
      const result = name.startsWith(".")
        ? resolver.resolveModuleName(name, dirname(path), ModuleKind.ESNext, { snapshot })
            .resolvedModule
        : undefined;

      edges.set(name, result && paths.get(result.resolvedFileName));
    }

    graph.set(file, edges);
  }

  return graph;
}
