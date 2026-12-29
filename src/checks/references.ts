import * as z from "zod";
import { parseDefinition } from "../engine/config/validation.public.ts";
import type { Binding } from "../engine/model/contract.public.ts";
import { findReferenceIssues, referenceFiles } from "../plugin/references.public.ts";
import { withRelatedFiles } from "../plugin/scope.public.ts";
import { onProject } from "../plugin/project.public.ts";

const name = z.string().trim().min(1);
const path = name.refine(
  (value) => !/^(?:!|\/|[A-Za-z]:)|\\|\0/.test(value) && !value.split("/").includes(".."),
);
const binding = z.strictObject({ file: path.transform((file) => file.replace(/^\.\//, "")), name });
const schema = z.strictObject({
  from: path,
  createdBy: binding,
  in: binding.extend({ method: name.exactOptional() }),
});

/** Describe a declaration and the exact place where the resulting value must appear. */
export interface ReferenceOptions {
  /** Root-relative glob selecting the modules that can declare values. */
  readonly from: string;
  /** A direct call to this exported factory creates an expected entry. Local import aliases work. */
  readonly createdBy: Binding;
  /** Exported array or record of arrays, or a top-level fluent chain with an explicit method name. */
  readonly in: Binding & { readonly method?: string };
}

/**
 * Require a direct reference to each matching export exactly once in a named collection.
 * Checking either the collection or a producer checks both sides. A spread or a computed argument
 * fails explicitly. This check never executes project code or counts unrelated usages.
 * The factory export must be in the analyzed set. Only direct exported variable initializers count.
 * @example referencedOnce({from:"plugins/**",createdBy:{file:"core.ts",name:"plugin"},in:{file:"app.ts",name:"registry"}})
 */
export function referencedOnce(input: ReferenceOptions) {
  const query = { ...parseDefinition(schema, input), count: 1 };
  const target = query.in;
  const label = target.method ? `${target.name}.${target.method}` : target.name;

  const create = onProject(function* ({ project }) {
    for (const issue of findReferenceIssues(project, query)) {
      const guideline =
        issue.kind === "unverifiable"
          ? target.method
            ? "Pass each entry directly in the method chain."
            : "Use an array or an object of arrays with explicit references."
          : issue.references.length
            ? `Remove the duplicate in ${target.file}.`
            : `Add ${issue.entry.name} to ${label} in ${target.file}.`;
      yield { at: issue.at, related: issue.related, message: issue.message, guideline };
    }
  });

  return withRelatedFiles(create, (project) => referenceFiles(project, query));
}
