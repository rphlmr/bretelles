import type { PluginProject } from "../plugin/modules.public.ts";
import { posix } from "node:path";
import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import { isSource, parent } from "../engine/ownership/contract.public.ts";
import { withRelatedFiles } from "../plugin/scope.public.ts";
import { onProject } from "../plugin/project.public.ts";

const pattern = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => !/^(?:!|\/|[A-Za-z]:)|\\|\0/.test(value) && !value.split("/").includes(".."),
    "Expected a project-relative glob.",
  );
const options = z.strictObject({ in: pattern, files: z.array(pattern).min(1) });

/**
 * Check every matching nonempty folder touched by the current scope.
 * Each glob must match at least one path relative to that folder. All indexed siblings remain visible.
 * Opt in to asset names with sources.pathsOnly. The linter must visit the reporting file
 * (the first JS/TS file by path, falling back to the first path when no source exists).
 * @example requireFiles({in:"content/*",files:["page.yaml","{post.md,article.mdx}"]})
 */
export function requireFiles(input: {
  /** Root-relative folder glob. */
  readonly in: string;
  /** One or more requirements. Use brace globs for alternate filenames. */
  readonly files: readonly string[];
}) {
  const { in: folder, files } = parseDefinition(options, input);
  function* folders(project: PluginProject) {
    const groups = new Map<string, string[]>();

    // Keep the reporting file and its native overrides stable across selections.
    for (const file of [...project.files].toSorted()) {
      for (let dir = parent(file); dir; dir = parent(dir)) {
        if (!posix.matchesGlob(dir, folder)) continue;

        const paths = groups.get(dir) ?? [];
        paths.push(file);
        groups.set(dir, paths);
      }
    }

    for (const [dir, paths] of groups) {
      const selected = paths.find((file) => project.selected.has(file));
      const anchor = paths.find(isSource) ?? paths[0];

      if (!selected || !anchor) continue;

      yield { dir, paths, anchor, selected };
    }
  }

  const create = onProject(function* ({ project }) {
    for (const { dir, paths, anchor, selected } of folders(project)) {
      for (const required of files) {
        if (paths.some((file) => posix.matchesGlob(file.slice(dir.length + 1), required))) continue;

        yield {
          at: { file: anchor, line: 1, column: 1 },
          related: selected,
          message: `${dir} has no file matching "${required}".`,
        };
      }
    }
  });

  return withRelatedFiles(create, (project) =>
    Array.from(folders(project), ({ anchor }) => anchor),
  );
}
