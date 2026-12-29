import { execFileSync } from "node:child_process";
import type { Context } from "./adapter.public.ts";
import { isRecord } from "../engine/config/validation.public.ts";

type Off = "off" | "allow" | 0;
type Disabled = Off | readonly [Off, ...unknown[]] | undefined;

// Distribute first so an override can enable a rule disabled in another section.
// Widened JSON settings stay selectable until validation can inspect their actual severity.
type EnabledKeys<R> = {
  [K in keyof R]-?: R[K] extends Disabled ? never : K;
}[keyof R] &
  string;

type Keys<T> = T extends object
  ? "rules" extends keyof T
    ? EnabledKeys<NonNullable<T["rules"]>>
    : never
  : never;

export type FlatNames<C> = C extends readonly (infer S)[]
  ? Keys<S>
  : Keys<C> | (C extends { readonly overrides: readonly (infer O)[] } ? Keys<O> : never);

export function unconfirmedRules(
  input: Context & {
    unresolved: ReadonlySet<string>;
    program: string;
    args: readonly string[];
    canonical?: (key: string) => string;
  },
) {
  const { program, args, root, env, canonical = (key) => key } = input;
  const output = execFileSync(program, args, {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 64 * 1024 * 1024,
  });
  const config: unknown = JSON.parse(output);

  if (!isRecord(config)) throw new Error("Expected a resolved lint configuration.");

  const sections: unknown[] = [
    config,
    ...(Array.isArray(config.overrides) ? config.overrides : []),
  ];
  const names = new Set<string>();

  for (const section of sections) {
    if (!isRecord(section) || !isRecord(section.rules)) continue;

    for (const [name, setting] of Object.entries(section.rules)) {
      const level: unknown = Array.isArray(setting) ? setting[0] : setting;

      if (level === "error" || level === "warn" || level === "deny" || level === 1 || level === 2)
        names.add(canonical(name));
    }
  }

  return [...input.unresolved].filter((name) => !names.has(name));
}
