import {
  defineRules,
  exportsUsedOnlyBy,
  maxParameters,
  noCycles,
  publicEntries,
} from "../src/plugin.ts";
import pkg from "../package.json" with { type: "json" };

export const testFiles = ["**/*.test.*", "test/**"];
const entries = Object.values(pkg.exports).map((entry) =>
  entry.import.replace("./dist/", "src/").replace(/\.js$/, ".ts"),
);

const sdkEntries = new Set(entries.filter((file) => file.split("/").length === 2));

const parameterGuideline =
  "Use one object with named properties for three or more parameters. Preserve signatures required by external callers.";

const parameters = maxParameters({
  max: 2,
  isExternal: ({ callback, decorated }) => callback || decorated,
});

export const sourceRules = defineRules({
  "private-module-file": {
    guideline:
      "Import another module through its *.public.ts API, including types. Keep implementation details inside their owner.",
    rule: publicEntries({
      groupBy: "src/*",
      entries: "**/*.public.ts",
      // Root package entries assemble the SDK. Only the adapter rule governs access to adapters.
      except: ({ from, owner }) => sdkEntries.has(from.file) || owner === "src/adapters",
    }),
  },

  "no-test-only-exports": {
    guideline:
      "Move test helpers into test support. Remove unused implementations and their obsolete tests. Keep public SDK entry points accessible.",
    rule: exportsUsedOnlyBy({ from: ["src/**", "bretelles/**"], by: testFiles, except: entries }),
  },

  "no-cycles": {
    guideline:
      "Keep imports acyclic, including types. Move shared contracts into a module that neither implementation owns.",
    rule: noCycles({ includeTypes: true }),
  },

  "named-parameters": {
    guideline: parameterGuideline,
    rule: parameters.internal,
  },

  "review-external-signature": {
    guideline: `${parameterGuideline}\nCheck the caller's signature before changing this callback.`,
    rule: parameters.external,
  },
});
