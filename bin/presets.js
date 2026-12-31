import { readFileSync } from "node:fs";

const usage = "Usage: bretelles presets [name | extend] [--json]";

/** Ship one guide for readers and the CLI. The installation test checks it against every export. */
function catalog() {
  const guide = readFileSync(new URL("../PRESETS.md", import.meta.url), "utf8");
  const entries = new Map();
  for (const section of guide.split(/^## /mu).slice(1)) {
    const [title, description] = section.split(/\r?\n\r?\n/u);
    const name = title === "Extend a preset" ? "extend" : /^([a-z]\w*)\(\)$/u.exec(title)?.[1];
    if (!name) continue;
    const summary = description.replace(/\s+/gu, " ").trim();
    const example = /```ts\r?\n([\s\S]*?)```/u.exec(section)?.[1];
    entries.set(name, { name, summary, example, markdown: `## ${section.trim()}` });
  }
  return entries;
}

/** This command never evaluates the caller's project configuration. */
export function showPresets(args) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(usage);
    return 0;
  }
  const json = args.includes("--json");
  const names = args.filter((arg) => arg !== "--json");
  const entries = catalog();
  if (names.length > 1 || args.length !== names.length + Number(json)) {
    console.error(usage);
    return 2;
  }
  if (names.length) {
    const entry = entries.get(names[0]);
    if (!entry) {
      console.error(
        `Unknown preset "${names[0]}". Run bretelles presets to list the available presets.`,
      );
      return 2;
    }
    console.log(json ? JSON.stringify(entry) : entry.markdown);
    return 0;
  }

  entries.delete("extend");
  const list = Array.from(entries.values(), ({ name, summary }) => ({ name, summary }));
  if (json) {
    console.log(JSON.stringify(list));
  } else {
    for (const { name, summary } of list) console.log(`${name}()  ${summary}`);
    console.log(
      "\nRun bretelles presets <name> for options and an example, or bretelles presets extend for a local policy.",
    );
    console.log(
      "Add --json for structured output. Use bretelles check --discover to inspect a project.",
    );
  }
  return 0;
}
