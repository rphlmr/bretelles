import {
  defineRules,
  exportsUsedOnlyBy,
  noCycles,
  onEach,
  publicEntries,
} from "../../src/plugin.ts";
import pkg from "../../package.json" with { type: "json" };

export const testFiles = ["**/*.test.*", "test/**"];
const entries = Object.values(pkg.exports).map((entry) =>
  entry.import.replace("./dist/", "src/").replace(/\.js$/, ".ts"),
);

const sdkEntries = new Set(entries.filter((file) => file.split("/").length === 2));

const parameterGuideline =
  "Use one object with named properties for three or more parameters. Preserve signatures required by external callers.";

function parameters(external: boolean) {
  return onEach("signatures", ({ name, count, callback, decorated }) => {
    if (count < 3 || (callback || decorated) !== external) return;

    return `${name} takes ${count} parameters.`;
  });
}

export const sourceRules = defineRules({
  "private-module-file": {
    guideline:
      "Import another module through its *.public.ts API, including types. Keep implementation details inside their owner.",
    create: publicEntries({
      groupBy: "src/*",
      entries: "**/*.public.ts",
      // Root package entries assemble the SDK. Only the adapter rule governs access to adapters.
      except: ({ from, owner }) => sdkEntries.has(from.file) || owner === "src/adapters",
    }),
  },

  "no-test-only-exports": {
    guideline:
      "Move test helpers into test support. Remove unused implementations and their obsolete tests. Keep public SDK entry points accessible.",
    create: exportsUsedOnlyBy({ from: ["src/**", "bretelles/**"], by: testFiles, except: entries }),
  },

  "no-cycles": {
    guideline:
      "Keep imports acyclic, including types. Move shared contracts into a module that neither implementation owns.",
    create: noCycles({ includeTypes: true }),
  },

  "named-parameters": {
    guideline: parameterGuideline,
    create: parameters(false),
  },

  "review-external-signature": {
    guideline: `${parameterGuideline}\nCheck the caller's signature before changing this callback.`,
    create: parameters(true),
  },
});
