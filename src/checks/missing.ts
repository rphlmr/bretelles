import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { SourceFileSchema } from "../definitions/contract.public.ts";
import type { Dependency, Phase } from "../engine/model/contract.public.ts";
import { getImports, type ImportQuery } from "../project.ts";
import { assertVisitor } from "../engine/config/sync.public.ts";
import { withRelatedFiles } from "../plugin/scope.public.ts";
import { onProject } from "../plugin/project.public.ts";

const phaseSchema = z.enum(["runtime", "type"]);
const query = z.strictObject({
  from: SourceFileSchema,
  phase: phaseSchema.exactOptional(),
  matching: z.strictObject({
    from: SourceFileSchema.exactOptional(),
    under: z.string().exactOptional(),
    target: SourceFileSchema.exactOptional(),
    specifier: z.string().min(1).exactOptional(),
    member: z.string().min(1).exactOptional(),
    phase: phaseSchema.exactOptional(),
    includeOpaque: z.boolean().exactOptional(),
  }),
});

/** Describe modules that should be imported by the same file. */
interface MissingImports {
  /** A single root-relative path that should import the matched modules. */
  readonly from: string;
  /** Which imports from that file count. Omit to include both types and values. */
  readonly phase?: Phase;
  /** Identify the other modules by an import they contain. */
  readonly matching: ImportQuery;
}

/**
 * Visit one matching edge per module missing a direct import from a designated file.
 * Selecting the importing file rechecks all candidates. An absent importing file is outside the check.
 * @example missingImports({from:"app.ts",phase:"runtime",matching:{specifier:"widgets"}}, () => "Import this widget in app.ts.")
 */
export function missingImports(
  input: MissingImports,
  inspect: (edge: Dependency) => string | undefined,
) {
  assertVisitor(inspect);
  const { from, phase, matching } = parseDefinition(query, input);

  const create = onProject(function* ({ project }) {
    if (!project.files.has(from)) return;

    const seen = new Set(
      getImports(project, { from, ...(phase && { phase }) })
        .filter((edge) => edge.resolution === "source" || edge.resolution === "package_export")
        .map((edge) => edge.target),
    );

    for (const edge of getImports(project, matching)) {
      if ((!project.selected.has(edge.file) && !project.selected.has(from)) || seen.has(edge.file))
        continue;

      seen.add(edge.file);
      const message = inspect(edge);

      if (message !== undefined) yield { at: edge, related: from, message };
    }
  });

  return withRelatedFiles(create, (project) =>
    project.selected.has(from) ? getImports(project, matching).map((edge) => edge.file) : [],
  );
}
