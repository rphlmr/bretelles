import { isAbsolute } from "node:path";

/** Relative paths use forward slashes. Paths on a different Windows drive stay absolute. */
export function isOutsideRoot(path: string) {
  return isAbsolute(path) || path === ".." || path.startsWith("../");
}

/** Match a directory exactly, so similarly prefixed paths stay independent. */
export function contains(directory: string, path: string): boolean {
  return directory === "" || path === directory || path.startsWith(`${directory}/`);
}

/** Project paths use forward slashes regardless of the host platform. */
export function parent(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

/** Declaration files may describe a colocated implementation. */
export function isDeclaration(file: string): boolean {
  return /\.d\.[cm]?ts$/.test(file);
}

export function isSource(file: string): boolean {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) && !isDeclaration(file);
}
