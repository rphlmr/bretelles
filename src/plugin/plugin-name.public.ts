// The default preset namespace follows Oxlint and Bun. ESLint uses its registration key.
export function nativeName(name: string) {
  return name
    .replace(/\/(?:eslint|oxlint)-plugin$/, "")
    .replace(/(^|\/)(?:eslint|oxlint)-plugin-/, "$1");
}

export function isPluginAlias(name: string) {
  return /^(?:@[\w.-]+(?:\/[\w.-]+)?|[\w.-]+)$/.test(name) && nativeName(name) === name;
}

type Prefix = "eslint-plugin" | "oxlint-plugin";
type Short<N> = N extends `${Prefix}-${infer Rest}` ? Rest : N;

/** Oxlint keeps a scope on its own for a package named @scope/eslint-plugin. */
export type NativeName<N> = N extends `${infer S}/${infer Name}`
  ? Name extends Prefix
    ? S
    : `${S}/${Short<Name>}`
  : Short<N>;
