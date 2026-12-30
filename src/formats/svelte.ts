import type { Document } from "./document.ts";
import { peer } from "./peer.ts";
import { readTemplate } from "./template.ts";

export function readSvelte(document: Document) {
  const { parse } = peer("svelte/compiler");
  const root = parse(document.text, { modern: true });

  for (const role of ["module", "instance"] as const) {
    const script = root[role];

    if (!script) continue;

    const lang = script.attributes.find((attr) => attr.name === "lang")?.value;
    const value = Array.isArray(lang) ? lang[0] : undefined;
    const { start, end } = script.content;

    if (start === undefined || end === undefined) throw new Error("Cannot locate Svelte script.");

    document.script({
      region: { format: "svelte", role },
      moduleExports: role === "module",
      start,
      end,
      lang: value?.type === "Text" ? value.data : "js",
    });
  }

  readTemplate({
    document,
    root: [root.options?.attributes, root.fragment, root.comments],
    region: { format: "svelte", role: "template" },
  });
}
