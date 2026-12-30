import { assertVisitor, handleInvalidPromise } from "../engine/config/sync.public.ts";
import type { Location } from "../engine/model/contract.public.ts";
import type { NativeContext, PluginFile, ProjectContext, ProjectIssue } from "./contract.ts";
import { diagnosticMessage, reportAt } from "./diagnostics.public.ts";
import { yielded } from "./yielded.ts";
import { indexed } from "./scope.public.ts";

type Query = (context: ProjectContext) => Iterable<ProjectIssue, void>;

// Capture the coordinates before a generator can reuse its location for the next issue.
function location(at: Location | string, project: PluginFile["project"]): Location {
  const { file, line, column } =
    typeof at === "string" ? { file: at, line: 1, column: 1 } : (at ?? {});

  if (!project.files.has(file) && !project.sources?.get(file)?.importsOnly) {
    handleInvalidPromise(at);
    throw new TypeError(`Expected a project file, received "${file}".`);
  }

  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1)
    throw new TypeError(`Invalid project report location "${file}:${line}:${column}".`);

  return { file, line, column };
}

function collect(input: PluginFile, query: Query) {
  const { project } = input;
  const byFile = new Map<string, ProjectIssue[]>();
  const selected = (file: string) =>
    project.selected.has(file) || project.selectedConsumers?.has(file);

  for (const issue of yielded(query({ project }), "onProject")) {
    if (!issue?.at || typeof issue.at !== "object") {
      handleInvalidPromise(issue);
      throw new TypeError("Each project issue needs an at location and a message.");
    }

    const at = location(issue.at, project);
    const related = issue.related === undefined ? undefined : location(issue.related, project);
    const incoming = input.focused && !selected(at.file);

    if (incoming && (!related || !selected(related.file))) continue;

    const report = {
      at,
      related: incoming ? related : undefined,
      message: diagnosticMessage(issue.message),
      ...(issue.guideline !== undefined && { guideline: diagnosticMessage(issue.guideline) }),
    };

    const reports = byFile.get(at.file) ?? [];
    reports.push(report);
    byFile.set(at.file, reports);
  }

  return byFile;
}

/**
 * Return a synchronous iterable of issues, such as a query result, an array or a generator.
 * Return [] for a clean project. The first Program visit consumes the iterable once per
 * session. Each file's native listener emits its own issues under its own overrides.
 * For a cross-file issue, set related to the other endpoint so a focused check can find it.
 * @example onProject(({ project }) => findReferenceIssues(project, options))
 */
export function onProject(query: Query) {
  assertVisitor(query, { allowGenerator: true });
  const cache = new WeakMap<object, ReturnType<typeof collect>>();

  return indexed((context: NativeContext, input: PluginFile) => ({
    Program() {
      if (
        input.focused &&
        input.project.selected.size === 0 &&
        !input.project.selectedConsumers?.size
      )
        return;

      let byFile = cache.get(input.session);

      if (!byFile) {
        byFile = collect(input, query);
        cache.set(input.session, byFile);
      }

      for (const issue of byFile.get(input.file) ?? []) reportAt({ context, input }, issue);
    },
  }));
}
