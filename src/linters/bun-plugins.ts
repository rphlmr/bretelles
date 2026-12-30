import type { Format } from "./config-root.ts";

// These entries in [lint].plugins name features of Bun itself. Other strings
// (including a relative path or the name of a JS plugin) are module specifiers.
const bundled = new Set([
  "eslint",
  "import",
  "jest",
  "jsx-a11y",
  "nextjs",
  "node",
  "oxc",
  "promise",
  "react",
  "react-perf",
  "typescript",
  "unicorn",
  "vitest",
]);
const aliases = new Set([
  "import-x",
  "jsx_a11y",
  "react-hooks",
  "react_perf",
  "@typescript-eslint",
]);

export function bundledPlugin(name: string, format: Format | undefined) {
  return (
    bundled.has(name) ||
    aliases.has(name) ||
    (format === "eslint" && (name === "@next/next" || name === "n"))
  );
}

// Oxlint-format overrides may retain settings for an inactive builtin.
// Only root plugins and the plugins of this particular override apply.
export function requiredPlugin(id: string) {
  const prefix = id.slice(0, id.lastIndexOf("/"));

  return id.includes("/") && bundled.has(prefix) ? prefix : undefined;
}
