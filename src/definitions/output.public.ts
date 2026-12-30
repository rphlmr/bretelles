import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdtempDisposableSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

const mib = 1024 * 1024;
export const maxResponseBytes = 256 * mib;

interface Command {
  program: string;
  args: readonly string[];
  root: string;
  env: Record<string, string | undefined>;
  input?: string;
  descriptor?: 1 | 3;
  timeout?: number;
}

// Keep filenames intact across block boundaries, including multi-byte UTF-8
// and newlines in Git's NUL-delimited paths.
function* records(path: string, separator: "\n" | "\0") {
  const buffer = Buffer.alloc(64 * 1024);
  const decoder = new StringDecoder("utf8");
  let rest = "";
  const fd = openSync(path, "r");

  try {
    for (let size = readSync(fd, buffer); size; size = readSync(fd, buffer)) {
      const entries = (rest + decoder.write(buffer.subarray(0, size))).split(separator);
      rest = entries.pop() ?? "";

      for (const entry of entries) {
        const value = separator === "\n" && entry.endsWith("\r") ? entry.slice(0, -1) : entry;

        if (value) yield value;
      }
    }

    rest += decoder.end();

    if (rest) yield rest;
  } finally {
    closeSync(fd);
  }
}

// Native checks are synchronous and must run once. Spool large outputs to a
// private file instead of retrying a command after spawnSync exhausts a pipe.
export function capture({ program, args, root, env, input, descriptor = 1, timeout }: Command) {
  using scope = new DisposableStack();
  const dir = scope.use(mkdtempDisposableSync(join(tmpdir(), "bretelles-output-")));
  const path = join(dir.path, "output");
  const fd = openSync(path, "wx", 0o600);

  let result;

  try {
    result = spawnSync(program, args, {
      cwd: root,
      env,
      input,
      timeout,
      encoding: "utf8",
      stdio: descriptor === 3 ? ["pipe", "ignore", "pipe", fd] : ["pipe", fd, "pipe"],
      maxBuffer: 64 * mib,
    });
  } finally {
    closeSync(fd);
  }

  const { status, signal, stderr, error } = result;
  const cleanup = scope.move();

  return {
    status,
    signal,
    error,
    stderr,
    records: (separator: "\0" | "\n") => records(path, separator),
    text(label: string, advice = "Check fewer files or narrow the native lint selection.") {
      const { size } = statSync(path);

      if (size > maxResponseBytes)
        throw new Error(
          `${label} produced ${Math.ceil(size / mib)} MiB, above the ${maxResponseBytes / mib} MiB limit. ${advice} No partial results were returned.`,
        );

      return readFileSync(path, "utf8");
    },
    [Symbol.dispose]() {
      cleanup.dispose();
    },
  };
}
