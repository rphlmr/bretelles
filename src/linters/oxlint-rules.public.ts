// Oxlint accepts these namespaces in config, but can print or report a different one.
// Only rewrite complete reserved prefixes. An ESLint flat config owns its aliases.
const prefixes = {
  eslint: "",
  "@typescript-eslint": "typescript/",
  "react-hooks": "react/",
  "import-x": "import/",
  "@next/next": "nextjs/",
  "jsx-a11y-x": "jsx-a11y/",
  jsx_a11y: "jsx-a11y/",
  react_perf: "react-perf/",
} as const;
const namespaces = new Map<string, string>(Object.entries(prefixes));

// These TypeScript extension rules resolve to the core rule in Oxlint's --print-config.
// Other same-name rules (e.g. typescript/require-await) retain separate settings.
const core = [
  "class-methods-use-this",
  "default-param-last",
  "init-declarations",
  "max-params",
  "no-array-constructor",
  "no-dupe-class-members",
  "no-empty-function",
  "no-loop-func",
  "no-loss-of-precision",
  "no-magic-numbers",
  "no-redeclare",
  "no-restricted-imports",
  "no-shadow",
  "no-unused-expressions",
  "no-unused-private-class-members",
  "no-unused-vars",
  "no-use-before-define",
  "no-useless-constructor",
] as const;
const extensions: ReadonlySet<string> = new Set(core);

type Prefixes = typeof prefixes;
type NativeId<K> = K extends `${keyof Prefixes}/${string}`
  ? {
      [P in keyof Prefixes]: K extends `${P}/${infer R}`
        ? R extends `${string}/${string}`
          ? K
          : `${Prefixes[P]}${R}`
        : never;
    }[keyof Prefixes]
  : K;
type ResolveCore<K> = K extends `typescript/${infer Rule extends (typeof core)[number]}` ? Rule : K;
export type Canonical<K> = ResolveCore<NativeId<K>>;

/** Reuse Oxlint's option types for the aliases accepted by its runtime. */
export type AliasIds<Builtin> =
  | {
      [P in keyof Prefixes]: Builtin extends `${Prefixes[P]}${infer R}`
        ? R extends `${string}/${string}`
          ? never
          : `${P}/${R}`
        : never;
    }[keyof Prefixes]
  | `${"typescript" | "@typescript-eslint"}/${(typeof core)[number]}`;

/** Match settings and diagnostics internally. Guided findings retain the user's spelling. */
export function canonical(id: string) {
  const slash = id.lastIndexOf("/");

  if (slash < 0) return id;

  const namespace = id.slice(0, slash);
  const name = id.slice(slash + 1);
  const prefix = namespaces.get(namespace) ?? id.slice(0, slash + 1);

  return prefix === "typescript/" && extensions.has(name) ? name : prefix + name;
}
