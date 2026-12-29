import { defineRules, noImports, onProject } from "../../src/plugin.ts";

const adapters = "src/adapters/";
const shared = "src/linters/";
const native = /^(?:oxlint|eslint|bun)(?:\/|$)/;

export const adapterRules = defineRules({
  "adapter-boundaries": {
    guideline:
      "Keep each adapter independent. Put shared decoding and process handling in src/linters. Load the project's linter only when its adapter runs.",
    create: noImports(({ edge: { file, target, specifier, phase }, project }) => {
      if (file.startsWith("bretelles/")) return;

      if (phase === "runtime" && native.test(specifier))
        return `${file} loads the optional dependency ${specifier} at runtime.`;

      if (!target) return;

      const core = !file.startsWith(adapters) && !file.startsWith(shared);

      if (target.startsWith(adapters) || (core && target.startsWith(shared)))
        return `${file} depends on ${target}.`;

      if (!project.files.has(target) || target.startsWith("bretelles/"))
        return {
          message: `The published package imports local tooling from ${target}.`,
          guideline:
            "Move reusable code under src/ and keep tests and project rules outside the package.",
        };

      return undefined;
    }),
  },

  "adapter-tests": {
    guideline:
      "Test native arguments and report decoding beside the adapter. Run the packed CLI against the real tool in test/integration.",
    relatedFiles: [],
    create: onProject(function* ({ project }) {
      for (const file of project.selected) {
        const name = /^src\/adapters\/([^/]+)\.ts$/.exec(file)?.[1];

        if (!name) continue;

        for (const path of [`src/adapters/${name}.test.ts`, `test/integration/${name}.test.mjs`]) {
          if (!project.sources?.has(path)) {
            yield { at: { file, line: 1, column: 1 }, message: `Missing ${path}.` };
          }
        }
      }
    }),
  },
});
