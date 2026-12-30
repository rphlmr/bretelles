import type { Format } from "./contract.public.ts";
import { createDocument, type DocumentInput } from "./document.ts";
import { readers } from "./readers.ts";
import type { Comment } from "../engine/model/contract.public.ts";

export function readDocument(input: DocumentInput, reader: Format["name"]) {
  const document = createDocument(input);

  try {
    const resolveTags = readers[reader](document);
    return document.result(resolveTags);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);

    throw new Error(`Cannot inspect ${input.file}. ${reason}`, { cause });
  }
}

export type { Script, Reference } from "./document.ts";

export function mergeComments(groups: readonly (readonly Comment[])[]) {
  const byPosition = new Map<string, Comment>();

  for (const comments of groups)
    for (const comment of comments) byPosition.set(`${comment.line}:${comment.column}`, comment);

  return [...byPosition.values()].toSorted((a, b) => a.line - b.line || a.column - b.column);
}
