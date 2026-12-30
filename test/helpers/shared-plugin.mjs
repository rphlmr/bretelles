import { join } from "node:path";
import { createConsumer, success } from "./consumer.mjs";

// A platform team ships a typed plugin. Only its compiled public entry points reach the app.
export function installSharedPlugin() {
  using author = createConsumer(["oxlint@1.98.0"]);
  author.write(
    "package.json",
    JSON.stringify({
      name: "@acme/eslint-plugin-guard",
      version: "1.0.0",
      type: "module",
      files: ["dist"],
      exports: {
        ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
        "./short": { types: "./dist/short.d.ts", import: "./dist/short.js" },
      },
      peerDependencies: { bretelles: author.pkg.version },
    }),
  );
  author.write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        target: "ES2024",
        strict: true,
        exactOptionalPropertyTypes: true,
        declaration: true,
        rootDir: "src",
        outDir: "dist",
        types: ["node"],
      },
      include: ["src"],
    }),
  );
  author.write(
    "src/index.ts",
    `
import {
  definePlugin,
  definePreset,
  defineRules,
  noCallsInCallback,
  noReceiverInCallback,
  noImports,
  noCycles,
  maxParameters,
} from "bretelles/plugin";
import { mayHaveExternalSignature } from "bretelles/signatures";
const limits = maxParameters({ max: 2, isExternal: mayHaveExternalSignature });
export const shared = defineRules({
  "no-raw-db": {
    guideline: "Read through a loader.",
    rule: noImports({ from: "src/views/**", to: "src/server/**" }),
  },
  "no-cycles": { guideline: "Extract a common contract.", rule: noCycles({ includeTypes: true }) },
  "no-db-in-tx": {
    guideline: "Use the transaction handle.",
    rule: noReceiverInCallback({ method: "transaction" }),
  },
  "no-retry": {
    guideline: "Allow retry only when requested.",
    rule: noCallsInCallback({ of: { from: "react", names: ["useEffect"] }, methods: ["retry"] }),
  },
  signature: { guideline: "Check the external signature.", rule: limits.external },
});
const guard = definePlugin({ name: "@acme/eslint-plugin-guard", rules: shared, sources: {} });
export default guard;
export const recommended = definePreset(guard, {
  "no-db-in-tx": "error",
  "no-retry": "warn",
});
if (false) {
  // @ts-expect-error The builder accepts local names only.
  definePreset(guard, { "@acme/guard/no-raw-db": "error" });
  // @ts-expect-error This key does not exist in the plugin.
  definePreset(guard, { "no-raw-dbb": "error" });
  const settings = { "no-retry": "warn", typo: "error" } as const;
  // @ts-expect-error Spreads cannot introduce unknown rules either.
  definePreset(guard, { ...settings });
  // @ts-expect-error Invalid tuple severity.
  definePreset(guard, { signature: ["warning", {}] });
}
`,
  );
  author.write(
    "src/short.ts",
    `
import { definePlugin } from "bretelles/plugin";
import { shared } from "./index.js";
export default definePlugin({ name: "@acme/guard", rules: shared, sources: {} });
`,
  );
  success(author.types());
  const file = success(
    author.run([process.env.npm_execpath, "pack", "--ignore-scripts", "--silent"]),
  ).trim();

  return createConsumer([join(author.cwd, file), "oxlint@1.98.0", "eslint@10.17.0"]);
}
