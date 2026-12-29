import { delimiter } from "node:path";

/** Bun's --bun mode prepends a directory where the node executable points back to Bun. */
export function nodeEnvironment() {
  const path = process.env.PATH?.split(delimiter)
    .filter((directory) => directory !== process.env.npm_node_execpath)
    .join(delimiter);

  return { ...process.env, PATH: path };
}
