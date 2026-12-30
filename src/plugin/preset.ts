import { isRecord } from "../engine/config/validation.public.ts";
import { isPluginAlias, nativeName, type NativeName } from "./plugin-name.public.ts";

const levels = ["off", "warn", "error", 0, 1, 2] as const;
type Level = (typeof levels)[number];
type Setting = Level | readonly [Level, ...unknown[]];
type PluginShape = {
  readonly meta: { readonly name: string };
  readonly rules: Readonly<Record<string, unknown>>;
};
type RuleKey<P extends PluginShape> = keyof P["rules"] & string;
type Settings<P extends PluginShape> = Partial<Record<RuleKey<P>, Setting>>;

// Check spreads and variables too. Object keys such as 0 become strings at runtime.
type LocalKeys<T, P extends PluginShape> = {
  [K in keyof T]: K extends string | number ? (`${K}` extends RuleKey<P> ? unknown : never) : never;
};
type NativeSetting<V> = V extends readonly [...infer Tuple] ? Tuple : V;
type NativeRules<Name extends string, T> = {
  [K in keyof T & (string | number) as `${Name}/${K}`]: NativeSetting<T[K]>;
};

/** Call with the plugin's registration alias, or omit it to use the short package name. */
export interface Preset<Name extends string, T> {
  (): NativeRules<Name, T>;
  <Alias extends string>(name: Alias): NativeRules<Alias, T>;
}

function copySetting(setting: unknown) {
  return Array.isArray(setting) ? setting.slice() : setting;
}

/**
 * Select plugin rules by local name. Each call returns a fresh native rules map.
 * The linter validates rule options. Nested option values are shared.
 * @example const recommended = definePreset(guard, { "no-raw-db": "error" })
 * @example const config = { plugins: { policy: guard }, rules: recommended("policy") }
 */
export function definePreset<const P extends PluginShape, const T extends Settings<NoInfer<P>>>(
  plugin: P,
  rules: T & LocalKeys<T, NoInfer<P>>,
): Preset<NativeName<P["meta"]["name"]>, T>;
export function definePreset(plugin: PluginShape, rules: Record<string, Setting>) {
  if (typeof plugin?.meta?.name !== "string" || !isRecord(plugin.rules))
    throw new TypeError("Provide a plugin with meta.name and rules.");

  if (!isRecord(rules)) throw new TypeError("Provide a map of local plugin rule settings.");

  const namespace = nativeName(plugin.meta.name);
  const entries = Object.entries(rules).map(([id, setting]) => {
    if (id.includes("/") || !Object.hasOwn(plugin.rules, id))
      throw new TypeError(`Unknown rule "${id}" in "${namespace}". Use local rule names.`);

    const level = Array.isArray(setting) ? setting[0] : setting;

    if (!levels.includes(level))
      throw new TypeError(
        `Invalid severity for "${namespace}/${id}". Use off, warn, error, 0, 1 or 2.`,
      );

    return [id, copySetting(setting)] as const;
  });

  return (name = namespace) => {
    if (typeof name !== "string" || !isPluginAlias(name))
      throw new TypeError("Use a short plugin namespace for the preset.");

    return Object.fromEntries(
      entries.map(([id, setting]) => [`${name}/${id}`, copySetting(setting)]),
    );
  };
}
