import type { Guidance } from "../linters.ts";

export type Level = "error" | "warning" | "enabled" | "disabled" | "unknown";

export function level(setting: unknown): Level {
  const value: unknown = Array.isArray(setting) ? setting[0] : setting;

  if (value === "error" || value === "deny" || value === 2) return "error";

  if (value === "warn" || value === 1) return "warning";

  if (value === "off" || value === "allow" || value === 0) return "disabled";

  return "unknown";
}

/** Merge evidence from multiple files without claiming a uniform severity. */
export function status(levels: ReadonlySet<Level>): Pick<Guidance, "status" | "severity"> {
  if (levels.has("enabled")) return { status: "enabled" };

  const error = levels.has("error");
  const warning = levels.has("warning");

  if (error || warning) {
    if ((error && warning) || levels.has("unknown")) return { status: "enabled" };

    return { status: "enabled", severity: error ? "error" : "warning" };
  }

  return { status: levels.size && !levels.has("unknown") ? "disabled" : "unknown" };
}
