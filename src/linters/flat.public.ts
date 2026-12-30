import { execFileSync } from "node:child_process";
import type { Context } from "./native.ts";
import { isRecord } from "../engine/config/validation.public.ts";
import { level } from "./levels.ts";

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

export function nativeJson({
  program,
  args,
  root,
  env,
}: Context & { program: string; args: readonly string[] }) {
  const output = execFileSync(program, args, {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(output) as unknown;
}

export function printedConfig(input: Parameters<typeof nativeJson>[0]) {
  const config = nativeJson(input);

  if (!isRecord(config)) throw new Error("Expected a resolved lint configuration.");

  return config;
}

export function unconfirmedRules(
  input: Context & {
    unresolved: ReadonlySet<string>;
    program: string;
    args: readonly string[];
    canonical?: (key: string) => string;
  },
) {
  const { canonical = (key) => key } = input;
  const config = printedConfig(input);
  const sections: unknown[] = [
    config,
    ...(Array.isArray(config.overrides) ? config.overrides : []),
  ];
  const names = new Set<string>();

  for (const section of sections) {
    if (!isRecord(section) || !isRecord(section.rules)) continue;

    for (const [name, setting] of Object.entries(section.rules)) {
      const severity = level(setting);

      if (severity === "error" || severity === "warning") names.add(canonical(name));
    }
  }

  return [...input.unresolved].filter((name) => !names.has(name));
}
